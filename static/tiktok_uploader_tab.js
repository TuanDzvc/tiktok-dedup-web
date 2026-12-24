/* TikFlow Uploader — 1:1 Desktop Clone Web UI on checktiktok.site
 * Exact layout: Top bar + Left 7-tab sidebar + 6 Stat Cards + Full Toolbars + Exact Tables + Footer
 * Auto-connects to local host PC agent without needing any .bat on the host PC.
 */
(() => {
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const byId = (id) => document.getElementById(id);
    const fmtNum = (n) => Number(n || 0).toLocaleString('en-US');
    const renderEngineDownload = '/static/tikflow-test/Setup_TikFlow_Render_Engine.exe';
    const clientChromiumVersion = '150.0.7871.186';

    function isClientChromium(snap) {
        const agentId = latestState?.selected_agent_id || snap?.machine?.agent_id || '';
        return agentId.startsWith('pc-') || snap?.components?.some(c => c.id === 'chromium' && c.required === true);
    }

    function renderChromiumBadge(snap) {
        const badge = byId('tfSetFpBadge');
        if (!badge) return;
        const chromium = snap?.components?.find(c => c.id === 'chromium');
        const installedVersion = chromium?.path?.match(/[\\/]runtime[\\/](\d+(?:\.\d+){3})[\\/]/i)?.[1];
        const job = chromium?.install_job;
        if (job?.status === 'running' || job?.status === 'error') {
            badge.textContent = job.message;
        } else if (installedVersion) {
            badge.textContent = `v${installedVersion}`;
        } else if (isClientChromium(snap) && !chromium?.installed) {
            badge.textContent = `Chưa cài · Bản tải v${clientChromiumVersion}`;
        } else {
            badge.textContent = chromium?.installed ? 'Đã cài' : 'Chưa cài';
        }
    }
    // Mask credentials managed by TikFlow without presenting them as site login fields.
    const managedSecretInputAttrs = CSS.supports('-webkit-text-security', 'disc')
        ? 'type="text" autocomplete="off" autocapitalize="off" spellcheck="false" style="-webkit-text-security:disc"'
        : 'type="password" autocomplete="new-password"';

    let pollTimer = null;
    let isActiveTab = false;
    let activeNav = 'dashboard';
    let workspaceOwner = '';
    let selectedGroupId = '';    // '' = auto-pick first group (or 'all')
    let selectedGroupScope = null;
    const ungroupedFilter = '__ungrouped__';
    let dedupGroupId = '';
    let searchQuery = '';
    let selectedChannelIds = new Set();
    let dashboardLogChannelId = '';
    let latestState = null;
    let selectedAgentId = '';
    let agentSelectedManually = false;
    const channelRouteEdits = new Map();
    const uploadSettingEdits = new Map();
    const uploadCheckboxes = {
        delete_after_upload: ['tfChkDeleteAfter', 'tfMonChkDeleteAfter'],
        open_folder_upload_monitor: ['tfChkOpenFolderMonitor'],
        cleanup_cache_after_finish: ['tfChkOptimizeCache', 'tfMonChkAutoCache'],
    };

    function folderMonitorEnabled(snap = latestState?.snapshot) {
        if (uploadSettingEdits.has('open_folder_upload_monitor')) return uploadSettingEdits.get('open_folder_upload_monitor').value;
        const saved = snap?.run_settings?.open_folder_upload_monitor;
        if (typeof saved === 'boolean') return saved;
        return localStorage.getItem('tf_open_folder_upload_monitor:' + workspaceOwner) !== 'false';
    }
    let monitorDrawerOpen = false;
    let logChannelFilter = 'all';
    let activePresetName = '';
    let activePresetData = null;
    let presetJsonMode = false;
    let dirBrowserCallback = null;
    let dirBrowserCurrentPath = '';
    let dirBrowserSelectFile = false;
    let busyPoll = false;
    let dedupResultHtml = '';

    const REGION_CODES = {
        'us-new-york': 'us', 'us-california': 'us', 'us-texas': 'us', 'us': 'us', 'usa': 'us',
        'de-berlin': 'de', 'de': 'de',
        'uk-london': 'gb', 'uk': 'gb', 'gb': 'gb',
        'indonesia': 'id', 'id': 'id',
        'mx-streaming-optimized': 'mx', 'mx': 'mx',
        'jp-tokyo': 'jp', 'jp': 'jp',
        'kr-streaming-optimized': 'kr', 'kr': 'kr',
        'fr-paris': 'fr', 'fr': 'fr',
        'vn-hanoi': 'vn', 'vn': 'vn',
    };
    const REGION_LABELS = {
        'us-new-york': 'US · New York', 'us-california': 'US · California', 'us-texas': 'US · Texas',
        'de-berlin': 'DE · Berlin', 'uk-london': 'UK · London', 'indonesia': 'ID · Indonesia',
        'mx-streaming-optimized': 'MX · Streaming Optimized', 'jp-tokyo': 'JP · Tokyo',
        'kr-streaming-optimized': 'KR · Streaming Optimized', 'fr-paris': 'FR · Paris', 'vn-hanoi': 'VN · Vietnam',
        'none': 'Không chọn',
    };
    const REGION_COUNTRY_NAMES = [
        { region: 'us-new-york', cc: 'us', label: 'US · Mỹ' },
        { region: 'de-berlin', cc: 'de', label: 'DE · Đức' },
        { region: 'indonesia', cc: 'id', label: 'ID · Indonesia' },
        { region: 'mx-streaming-optimized', cc: 'mx', label: 'MX · Mexico' },
        { region: 'uk-london', cc: 'gb', label: 'UK · Anh' },
        { region: 'kr-streaming-optimized', cc: 'kr', label: 'KR · Hàn Quốc' },
        { region: 'jp-tokyo', cc: 'jp', label: 'JP · Nhật Bản' },
        { region: 'fr-paris', cc: 'fr', label: 'FR · Pháp' },
        { region: 'vn-hanoi', cc: 'vn', label: 'VN · Việt Nam' },
        { region: 'none', cc: '', label: 'Không chọn (Tùy chỉnh)' },
    ];
    function regionCodeFromId(val) {
        const k = String(val || '').trim().toLowerCase().replace(/_/g, '-');
        if (!k || k === 'none') return '';
        if (REGION_CODES[k]) return REGION_CODES[k];
        if (k === 'uk') return 'gb';
        if (/^[a-z]{2}$/.test(k)) return k;
        const prefix = k.split('-')[0];
        if (REGION_CODES[prefix]) return REGION_CODES[prefix];
        return '';
    }
    function regionFlagImg(val, cls = 'w-4 h-3', fallbackHtml = '<i class="fa-solid fa-globe text-sky-400 text-xs"></i>') {
        const cc = regionCodeFromId(val);
        if (cc) {
            return `<img src="https://flagcdn.com/24x18/${cc}.png" alt="${cc.toUpperCase()}" class="inline-block ${cls} rounded-[2px] object-cover align-middle shadow-sm shrink-0" onerror="this.style.display='none'" />`;
        }
        return fallbackHtml;
    }
    const AVATAR_COLORS = ['#f97316', '#22c55e', '#ec4899', '#06b6d4', '#a855f7', '#eab308', '#3b82f6', '#ef4444'];

    function isUploaderAllowed() {
        return typeof currentVipUser !== 'undefined' &&
            (currentVipUser?.role === 'admin' || currentVipUser?.uploader_access === true);
    }

    function authHeaders(extra = {}) {
        const tok = typeof getVipToken === 'function' ? getVipToken() : (localStorage.getItem('tikflow_vip_token') || '');
        return { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json', ...extra };
    }

    function toast(msg, kind = 'info') {
        const el = byId('tfToast');
        if (!el) return;
        const cls = {
            info: 'border-cyan-500/70 bg-[#0b2338] text-cyan-100',
            success: 'border-emerald-500/70 bg-[#0a291e] text-emerald-100',
            warn: 'border-amber-500/70 bg-[#2e1f0a] text-amber-100',
            error: 'border-rose-500/70 bg-[#320d17] text-rose-100',
        };
        el.className = `fixed bottom-5 left-1/2 -translate-x-1/2 z-[150] px-4 py-2.5 rounded-xl border text-xs font-extrabold shadow-2xl transition ${cls[kind] || cls.info}`;
        el.textContent = msg;
        el.classList.remove('hidden');
        clearTimeout(el._t);
        el._t = setTimeout(() => el.classList.add('hidden'), 4200);
    }

    // ── Inject Custom Desktop Styles ────────────────────────────────────
    if (!byId('tikflowDesktopCloneStyles')) {
        const st = document.createElement('style');
        st.id = 'tikflowDesktopCloneStyles';
        st.textContent = `
            #tiktokUploaderWorkspace .tf-shell {
                background: #12101a;
                border: 1px solid #2b2f52;
                border-radius: 14px;
                overflow: hidden;
                box-shadow: 0 24px 60px rgba(0,0,0,0.65);
                font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
            }
            #tiktokUploaderWorkspace .tf-topbar {
                background: linear-gradient(90deg, #131838 0%, #16183a 55%, #1d1532 100%);
                border-bottom: 1px solid #2e345e;
            }
            #tiktokUploaderWorkspace .tf-sidebar {
                width: 136px;
                background: #121324;
                border-right: 1px solid #26294a;
            }
            #tiktokUploaderWorkspace .tf-nav-btn {
                width: 100%;
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 10px 10px;
                border-radius: 10px;
                font-size: 12px;
                font-weight: 700;
                color: #dbe4ff;
                text-align: left;
                border: 1.5px solid transparent;
                transition: all .15s;
                line-height: 1.2;
            }
            #tiktokUploaderWorkspace .tf-nav-btn:hover {
                background: rgba(255,255,255,0.06);
                color: #fff;
            }
            #tiktokUploaderWorkspace .tf-nav-btn.active {
                background: linear-gradient(135deg, #fb7c14 0%, #ea580c 100%);
                border-color: #ffffff;
                color: #ffffff;
                box-shadow: 0 6px 18px rgba(249,115,22,0.35);
            }
            #tiktokUploaderWorkspace .tf-stat-card {
                border-radius: 11px;
                padding: 7px 10px;
                border: 1px solid rgba(148,163,184,0.25);
                display: flex;
                align-items: center;
                gap: 9px;
                min-height: 60px;
            }
            #tiktokUploaderWorkspace .tf-panel {
                background: linear-gradient(180deg, #21191a 0%, #191416 100%);
                border: 1px solid #4a3931;
                border-radius: 12px;
            }
            #tiktokUploaderWorkspace .tf-shell,
            .tf-util-menu {
                -webkit-font-smoothing: antialiased;
                -moz-osx-font-smoothing: grayscale;
                text-rendering: optimizeLegibility;
                font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
            }
            #tiktokUploaderWorkspace .tf-btn {
                border-radius: 8px;
                font-size: 12px;
                font-weight: 600;
                letter-spacing: 0.01em;
                color: #fff;
                padding: 6px 11px;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 5px;
                white-space: nowrap;
                border: 1px solid rgba(255,255,255,0.22);
                transition: filter .14s, transform .1s;
                cursor: pointer;
            }
            #tfModalUploadMonitor button:enabled {
                cursor: pointer;
                --tf-monitor-hover: #2563eb;
                transition: background-color .14s, border-color .14s, box-shadow .14s, color .14s, transform .1s;
            }
            #tiktokUploaderWorkspace .tf-btn:hover { filter: brightness(1.12); }
            #tfAssignFolderForm button:enabled:hover {
                filter: brightness(1.28) saturate(1.12);
                border-color: rgba(255,255,255,.62);
                box-shadow: 0 0 0 2px rgba(255,255,255,.12), 0 4px 12px rgba(0,0,0,.35);
                transform: translateY(-1px);
            }
            #tfModalUploadMonitor :is(#tfMonClearQueueBtn, #tfMonBtnStartAll, [data-tf-mon-play]) {
                --tf-monitor-hover: #f97316;
            }
            #tfModalUploadMonitor :is(#tfMonBtnStopAll, #tfMonCloseBtn, #tfMonTopX, [data-tf-mon-stop], [data-tf-mon-del]) {
                --tf-monitor-hover: #e11d48;
            }
            #tfModalUploadMonitor button:enabled:not([data-tf-preview-body]):hover {
                background-color: var(--tf-monitor-hover) !important;
                border-color: var(--tf-monitor-hover) !important;
                color: #fff !important;
                box-shadow: 0 0 0 1px rgba(255,255,255,.28), 0 0 10px var(--tf-monitor-hover);
                filter: none;
            }
            #tfMonGrid [data-tf-preview-tile]:hover {
                outline: 2px solid #fff;
                outline-offset: -2px;
            }
            #tfMonGrid [data-tf-preview-tile][data-selected="true"]:not(:hover) {
                outline: 1px solid #38bdf8;
                outline-offset: -1px;
            }
            @keyframes tf-monitor-card-focus {
                0%, 44%, 76% { box-shadow: inset 0 0 0 2px #fff; }
                22%, 60%, 100% { box-shadow: inset 0 0 0 2px transparent; }
            }
            #tfModalUploadMonitor :is(#tfMonBtnStopAll, [data-tf-mon-stop]):disabled {
                opacity: .4;
                cursor: not-allowed;
                filter: none;
            }
            #tiktokUploaderWorkspace .tf-btn:active,
            #tfModalUploadMonitor button:enabled:active { transform: scale(0.97); }
            #tfYoutubeToolbar .tf-yt-menu { position: relative; }
            #tfYoutubeToolbar summary { list-style: none; background: #262032; }
            #tfYoutubeToolbar .tf-yt-config-menu > summary { background: linear-gradient(135deg,#6941bc,#51328f); }
            #tfYoutubeToolbar .tf-yt-account-menu > summary { background: linear-gradient(135deg,#087d79,#08615f); }
            #tfYoutubeToolbar .tf-yt-upload-menu > summary { background: linear-gradient(135deg,#a34b18,#813411); }
            #tfYoutubeToolbar summary::-webkit-details-marker { display: none; }
            #tfYoutubeToolbar details[open] > summary { border-color: #38bdf8; }
            #tfYoutubeToolbar .tf-yt-popover {
                position: absolute;
                top: calc(100% + 6px);
                right: 0;
                z-index: 40;
                width: min(21rem, calc(100vw - 2rem));
                padding: 8px;
                border: 1px solid #514366;
                border-radius: 10px;
                background: #1b1725;
                box-shadow: 0 12px 28px #0008;
            }
            #tfYoutubeToolbar .tf-yt-popover-small { width: min(13rem, calc(100vw - 2rem)); }
            #tfYoutubeToolbar .tf-yt-upload-menu > .tf-yt-popover {
                width: max-content;
                max-width: calc(100vw - 2rem);
            }
            #tfYoutubeToolbar :is(.tf-yt-config-menu, .tf-yt-account-menu) > .tf-yt-popover {
                left: 50%;
                right: auto;
                transform: translateX(-50%);
            }
            #tfYoutubeToolsSlot > div { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); }
            #tfYoutubeOptionsSlot > div { align-items: stretch; flex-direction: column; }
            @media (max-width: 700px) {
                #tfYoutubeToolbar { position: relative; }
                #tfYoutubeToolbar .tf-yt-menu { position: static; }
                #tfYoutubeToolbar :is(.tf-yt-config-menu, .tf-yt-account-menu) > .tf-yt-popover {
                    left: auto;
                    right: 0;
                    transform: none;
                }
            }
            #tfPageAutoDedup { background: linear-gradient(125deg,#172329,#23291f 72%,#37291d); border-color:#008cc4; }
            .tf-dd-card { padding: 10px 13px; border:2px solid #394638; border-radius:14px; background:linear-gradient(155deg,#151f1a,#292e20); }
            .tf-dd-head, .tf-dd-title, .tf-dd-bar, .tf-dd-controls, .tf-dd-buttons { display:flex; align-items:center; gap:8px; }
            .tf-dd-head, .tf-dd-bar { justify-content:space-between; flex-wrap:wrap; }
            .tf-dd-title { gap:12px; }
            .tf-dd-title > span { display:grid; place-items:center; width:42px; height:42px; border:2px solid #38bdf8; border-radius:10px; background:#253a38; font-size:24px; }
            .tf-dd-title h3 { color:#38bdf8; font-size:18px; font-weight:800; }
            .tf-dd-title p { color:#d5e4f3; font-size:12px; }
            .tf-dd-controls, .tf-dd-buttons { flex-wrap:wrap; }
            .tf-dd-tile { display:flex; flex-direction:column; justify-content:space-between; gap:5px; min-height:68px; padding:7px 10px; border:1px solid #344035; border-radius:13px; background:linear-gradient(#171f1a,#271f18); color:#fbbf24; font-size:10px; font-weight:700; }
            .tf-dd-toggle { display:flex; align-items:center; gap:8px; min-width:110px; height:31px; color:#94a3b8; font-size:12px; cursor:pointer; }
            .tf-dd-toggle:has(:checked) { color:#34c759; }
            .tf-dd-toggle input { appearance:none; position:relative; width:50px; height:28px; border-radius:30px; background:#3b3e42; cursor:pointer; transition:background 150ms; }
            .tf-dd-toggle input::after { content:''; position:absolute; left:2px; top:2px; width:24px; height:24px; background:white; border-radius:50%; transition:transform 150ms; }
            .tf-dd-toggle input:checked { background:#34c759; }
            .tf-dd-toggle input:checked::after { transform:translateX(22px); }
            .tf-dd-tile select, .tf-dd-group { background:linear-gradient(110deg,#284b8e,#4c3b8e); border:1px solid #388ec9; border-radius:8px; color:white; padding:6px 10px; font-size:12px; }
            .tf-dd-tile select option { background:#262740; }
            .tf-dd-banner { margin-top:7px; padding:5px 10px; border:1px solid #6a342a; border-radius:6px; background:#3b281f; color:#f87171; font-size:11px; }
            .tf-dd-bar { margin-bottom:8px; font-size:13px; color:white; }
            .tf-dd-buttons .tf-btn { min-height:36px; padding-inline:13px; }
            .tf-dd-count { margin-left:4px; padding:1px 6px; border-radius:20px; background:#d97706; color:white; font-size:11px; }
            .tf-dd-remove { border:1px solid #ef4444; background:#482922; }
            #tfDedupWatchScroll { background:#161c1a; border:2px solid #394638; }
            #tiktokUploaderWorkspace #tfDedupWatchScroll th { background:linear-gradient(#1a231c,#2c2419); color:#fbbf24; font-size:10px; text-transform:uppercase; text-align:center; }
            #tiktokUploaderWorkspace #tfDedupWatchScroll td { height:46px; border:1px solid #303a32; }
            #tfDedupWatchTbody td:nth-child(n+3) { text-align:center; white-space:nowrap; }
            #tfDedupWatchScroll table { table-layout:fixed; min-width:840px; }
            #tfDedupWatchScroll th:nth-child(-n+2) { width:155px; }
            #tfDedupWatchScroll th:last-child { width:225px; }
            #tfDedupWatchTbody .tf-dd-channel { text-align:center; }
            #tfDedupWatchTbody .tf-dd-channel > div { display:flex; justify-content:center; align-items:center; gap:3px; }
            #tfDedupWatchTbody .tf-dd-channel .tf-copy-chip { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
            #tfDedupWatchTbody .tf-btn { font-size:10px; padding:5px 8px; }
            .tf-select-button {
                display:flex; align-items:center; justify-content:space-between; gap:8px;
                min-width:0; width:100%; min-height:33px; padding:5px 9px;
                border:1px solid #388ec9; border-radius:8px; background:#1d2b57;
                color:#e0f2fe; font-size:11.5px; font-weight:600; cursor:pointer;
            }
            .tf-select-button:hover { background:#243770; }
            .tf-select-button.tf-select-group { background:linear-gradient(110deg,#284b8e,#4c3b8e); }
            .tf-select-button:focus-visible { outline:2px solid #7dd3fc; outline-offset:2px; }
            .tf-select-button:disabled { opacity:.6; cursor:default; }
            .tf-select-label { display:flex; align-items:center; gap:6px; min-width:0; }
            .tf-select-label > span:last-child { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
            #tfPageCheckDup:not(.hidden) { display:flex; flex-direction:column; gap:12px; }
            #tfDupGroupBoard .tt-cg-board-card { width:100%; max-width:100%; zoom:1; }
            #tfDupGroupBoard .tf-dup-groups { display:grid; gap:9px; }
            #tfDupGroupBoard .tt-cg-group { padding:8px; }
            #tfDupGroupBoard .tt-cg-group-head { flex-wrap:wrap; min-height:24px; gap:6px; }
            #tfDupGroupBoard .tf-dup-group-toggle { display:inline-flex; align-items:center; gap:7px; min-width:0; padding:3px 4px; border-radius:5px; text-align:left; }
            #tfDupGroupBoard .tf-dup-group-toggle:hover { background:#22345b; }
            #tfDupGroupBoard .tf-dup-group-toggle:focus-visible { outline:2px solid #7dd3fc; }
            #tfDupGroupBoard .tf-dup-group-empty { color:#9bacc7; font-weight:600; font-size:11px; }
            #tfDupGroupBoard .tf-dup-empty-list { display:flex; flex-wrap:wrap; gap:6px; margin-top:5px; }
            #tfDupGroupBoard .tf-dup-empty-list span { padding:3px 8px; border:1px solid #344564; border-radius:6px; color:#c0cbe0; font-size:11px; }
            #tfDupGroupBoard .tt-cg-grid { display:flex; flex-wrap:wrap; gap:6px; margin-top:7px; }
            #tfDupGroupBoard .tt-cg-item { flex:0 0 140px; max-width:100%; height:92px; min-height:0; grid-template-rows:36px minmax(0,1fr); }
            #tfDupGroupBoard .tt-cg-name { display:block; min-height:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
            #tfDupGroupBoard .tt-cg-avatar { position:relative; width:36px; height:36px; }
            #tfDupGroupBoard .tt-cg-avatar img { position:absolute; inset:0; }
            #tiktokUploaderWorkspace:has(#tfPageCheckDup:not(.hidden)) :is(#tfTopPiaBtn,#tfTopLoginBtn,#tfTopRunGroupBtn) { display:none; }
            #tiktokUploaderWorkspace.tf-awaiting-snapshot :is([id^="tfPage"],#tfSummaryCards,#tfSidebarHardware,#tfSidebarRunCnt,#tuNavActiveBadge,#tfTopPiaBtn,#tfTopLoginBtn,#tfTopRunGroupBtn) { display:none; }
            html:has(#cgChannelDetailModal:not(.hidden)) { overflow:hidden; }
            #cgChannelDetailContent .tt-cg-modal-scroll { overscroll-behavior:contain; }
            #tfCustomDropdownMenu:has([data-tf-select-option]) { max-width:calc(100vw - 16px); overscroll-behavior:contain; }
            #tfCustomDropdownMenu:has([data-tf-pick-grp]) { padding:4px; border-radius:8px; }
            #tfCustomDropdownMenu [data-tf-pick-grp] { padding:4px 7px; gap:5px; font-size:11px; line-height:16px; }
            #tfCustomDropdownMenu [data-tf-pick-grp] > :first-child { width:14px; flex-shrink:0; }
            #tiktokUploaderWorkspace .tf-table th {
                background: #231c1a;
                color: #f3f4f6;
                font-size: 11.5px;
                font-weight: 700;
                padding: 6.5px 6px;
                border-bottom: 1px solid #473933;
                white-space: nowrap;
                text-align: center;
            }
            #tiktokUploaderWorkspace .tf-table td {
                padding: 4px 6px;
                border-bottom: 1px solid rgba(120,95,82,0.28);
                font-size: 12px;
                vertical-align: middle;
            }
            #tiktokUploaderWorkspace .tf-table tbody tr:nth-child(even) { background: rgba(255,255,255,0.018); }
            #tiktokUploaderWorkspace .tf-table tbody tr:hover { background: rgba(56,189,248,0.09); }
            #tiktokUploaderWorkspace .tf-table tbody tr.tf-row-selected { background: rgba(249,115,22,0.22) !important; }
            #tiktokUploaderWorkspace #tfDashTbody tr { height: 52px; user-select: none; }
            #tiktokUploaderWorkspace #tfDashTbody [data-tf-folder-input] { user-select: text; }
            :is(
                #tfDashTbody .tf-row-actions > button,
                #tfTopPiaBtn, #tfTopLoginBtn, #tfTopRunGroupBtn,
                #tfDashGroupBtn, #tfAccountTools > button, #tfSelParallelBtn,
                #tfPageDashboard button:is([data-tf-act="manage_groups"], [data-tf-act="assign_group"], [data-tf-act="assign_folder"], [data-tf-act="manage_proxy"]),
                #tfFolderUploadOptions > label,
                #tfDedupAddGroup, #tfDedupRunAll, #tfDedupShowLogs, #tfDedupRemoveAll,
                #tfDedupGroupBtn, #tfDedupWatchTbody button
            ) {
                cursor:pointer;
                transition:filter 120ms, box-shadow 120ms, transform 120ms;

                &:not(:disabled, :has(input:disabled)):is(:hover, :focus-visible, :has(input:focus-visible)) {
                    filter:brightness(1.25);
                    box-shadow:0 0 0 1px #e0f2fe, 0 2px 6px #0008;
                    transform:translateY(-1px);
                }

                &:not(:disabled, :has(input:disabled)):active { transform:translateY(0); }
                &:is(:disabled, :has(input:disabled)) { cursor:wait; }
            }
            #tfDashHiddenUploadLogScroll {
                height:96px; line-height:16px; scroll-snap-type:y mandatory;
            }
            #tfDashHiddenUploadLogScroll.tf-log-empty {
                height:16px; overflow:hidden;
            }
            html:has(#tfModalCheckPost:not(.hidden), #tfModalCheckResult:not(.hidden) #tfCheckResultCustomWrap:not(.hidden) #tfVpcsDialog),
            body:has(#tfModalCheckPost:not(.hidden), #tfModalCheckResult:not(.hidden) #tfCheckResultCustomWrap:not(.hidden) #tfVpcsDialog) {
                overflow:hidden; overscroll-behavior:none;
            }
            #tfModalCheckPost { overscroll-behavior:contain; }
            #tfCpDialogBody { max-height:100%; }
            #tfCpTableScroll { min-height:0; overscroll-behavior:contain; --tf-cp-row-height:56px; }
            #tfCpTableScroll .tf-cp-video-row { height:var(--tf-cp-row-height); }
            #tfCpTableScroll .tf-cp-video-row > td { padding-block:1px; }
            #tfCpTableScroll .tf-cp-cover {
                height:min(44px,calc(var(--tf-cp-row-height) - 4px));
                width:32px; vertical-align:middle;
            }
            #tfCpTableScroll .tf-cp-description { gap:2px; line-height:13px; }
            #tfCpTableScroll .tf-cp-description > p { line-height:13px; }
            #tfCpTableScroll .tf-cp-metrics { row-gap:1px; }
            #tfCpTableScroll .tf-cp-metrics > div { line-height:9px; }
            #tfCpTableScroll .tf-cp-metrics i { font-size:10px; }
            #tfCpTableScroll .tf-cp-metrics span { font-size:10px; margin-top:0; }
            #tfCpTableScroll .tf-cp-row-actions { gap:2px; padding-block:0; }
            #tfCpTableScroll .tf-cp-row-actions > button,
            #tfCpTableScroll .tf-cp-row-actions > div > button { height:clamp(16px, calc((var(--tf-cp-row-height) - 6px) / 2), 19px); padding-block:0; }
            #tfCpBulkBtn, #tfCpSearch { box-sizing:border-box; height:30px; padding-block:0; }
            #tfVpcsDialog { max-height:calc(100dvh - 32px); }
            #tfVpcsTableScroll { min-height:0; overflow:auto; overscroll-behavior:contain; --tf-cp-row-height:56px; }
            #tfVpcsTableScroll .tf-vpcs-row { height:var(--tf-cp-row-height); }
            #tfVpcsTableScroll .tf-vpcs-row > td { padding-block:2px; }
            #tfVpcsTableScroll th:nth-child(4) { width:164px; }
            #tfVpcsTableScroll .tf-vpcs-row td:nth-child(4) { white-space:nowrap; overflow:hidden; }
            #tfVpcsTableScroll .tf-vpcs-cover { width:32px; height:min(44px,calc(var(--tf-cp-row-height) - 5px)); vertical-align:middle; }
            #tfVpcsTableScroll .tf-vpcs-row td:nth-last-child(-n+2) > div { gap:2px; }
            #tfVpcsTableScroll .tf-vpcs-row td:nth-last-child(-n+2) :is(button,span) { padding-block:0; line-height:16px; white-space:nowrap; }
            #tfCpFooter > div:last-child > button,
            #tfCpFooter #tfCpFooterBatchBtn { height:28px; padding-block:0; white-space:nowrap; flex-shrink:0; }
            #tfCpCountSpin { display:inline-flex; width:100px; height:26px; overflow:hidden; border-radius:5px; border:1px solid #22d3ee; background:#164e63; }
            #tfCpCountSpin:focus-within { border-color:#a5f3fc; background:#0e7490; }
            #tfCpSelectCount { width:100%; min-width:0; padding:0 4px; outline:none; background:transparent; color:#ecfeff; text-align:center; }
            #tfCpSelectCount::placeholder { color:#ecfeff; opacity:1; }
            #tfCpSelectCount:focus::placeholder { opacity:0; }
            #tfCpCountSpin .tf-cp-count-steps { display:flex; flex-direction:column; flex:0 0 16px; background:#155e75; }
            #tfCpCountSpin button { flex:1; font-size:9px; line-height:1; color:#ecfeff; }
            #tfCpCountSpin button:hover { background:#0891b2; }
            #tfDashHiddenUploadLogScroll > div {
                height:16px; scroll-snap-align:start;
                white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
            }
            #tiktokUploaderWorkspace #tfStatsTbody tr { height: 56px; user-select: none; }
            .tf-channel-menu {
                position:fixed; z-index:170; width:max-content; max-width:min(220px,calc(100vw - 16px));
                max-height:calc(100vh - 16px); overflow:auto; padding:2px;
                border:1px solid #6c5ce7; border-radius:8px;
                background:linear-gradient(#2d1b69,#1e3a5f 55%,#1a3a4a);
                box-shadow:0 8px 25px #0008; color:#fff;
                font:700 11px/1.2 Tahoma,sans-serif;
            }
            .tf-channel-menu button {
                width:100%; display:flex; align-items:center; gap:5px; min-height:22px;
                border-radius:4px; padding:2px 5px; text-align:left;
            }
            .tf-channel-menu button:hover:not(:disabled),
            .tf-channel-menu button:focus-visible,
            .tf-channel-menu button[aria-expanded="true"] { background:#466bbc; color:#ffe27a; }
            .tf-channel-menu button:disabled { color:#73809a; cursor:default; }
            .tf-channel-menu-icon { width:16px; text-align:center; flex:none; font-size:14px; }
            .tf-channel-menu-arrow { margin-left:auto; padding-left:6px; flex:none; }
            #tiktokUploaderWorkspace #tfYtTbody tr[data-tf-yt-row] { user-select: none; }
            #tiktokUploaderWorkspace #tfYtTbody tr { height: 52px; }
            @keyframes tfWatchGlow {
                0%, 100% { box-shadow: inset 0 0 0 1.5px #6ee7b7, 0 0 6px rgba(52, 211, 153, 0.45); }
                50% { box-shadow: inset 0 0 0 1.5px #ffffff, 0 0 12px rgba(110, 231, 183, 0.9); }
            }
            #tiktokUploaderWorkspace .tf-yt-live-btn {
                border-color: #6ee7b7 !important;
                animation: tfWatchGlow 1.4s ease-in-out infinite;
            }
            #tiktokUploaderWorkspace .tf-copy-chip {
                cursor: pointer;
                border-radius: 4px;
                padding: 1px 4px;
                transition: background .12s, color .12s;
            }
            #tiktokUploaderWorkspace .tf-copy-chip:hover {
                background: rgba(56, 189, 248, 0.22);
                color: #7dd3fc !important;
                text-decoration: underline;
            }
            #tiktokUploaderWorkspace .tf-folder-input {
                background: #141c33;
                border: 1px solid #35528a;
                color: #dbeafe;
                border-radius: 5px;
                padding: 1.5px 7px;
                font-size: 10.5px;
                line-height: 1.35;
                font-family: Consolas, 'Cascadia Mono', monospace;
                display: block;
                box-sizing: content-box;
                outline: none;
                transition: border-color .15s, background .15s;
            }
            #tiktokUploaderWorkspace .tf-folder-input:focus {
                border-color: #38bdf8;
                background: #0f172a;
                color: #ffffff;
            }
            .tf-util-menu {
                background: linear-gradient(135deg, #183f59 0%, #303a68 50%, #503052 100%);
                border: 1px solid #6474a5;
                border-radius: 10px;
                box-shadow: 0 18px 42px rgba(0,0,0,0.82);
                width: max-content;
            }
            .tf-util-item {
                width: 100%;
                text-align: left;
                padding: 5.5px 10px;
                border-radius: 6px;
                font-size: 12px;
                font-weight: 600;
                letter-spacing: 0.01em;
                color: #fff;
                display: flex;
                align-items: center;
                gap: 7px;
                white-space: nowrap;
                cursor: pointer;
                transition: background .12s;
            }
            .tf-util-item:hover,
            .tf-util-item.active {
                background: linear-gradient(90deg, #2563eb 0%, #6d3fc0 100%);
            }
        `;
        document.head.appendChild(st);
    }

    // ── Inject Main Tab Button on checktiktok.site ──────────────────────
    const tabsWrap = byId('mainWorkspaceTabs')?.firstElementChild;
    if (tabsWrap && !byId('tabMainTikTokUploader')) {
        const btn = document.createElement('button');
        btn.id = 'tabMainTikTokUploader';
        btn.type = 'button';
        btn.className = 'hidden px-5 py-2.5 rounded-xl bg-transparent hover:bg-slate-800/90 text-slate-300 hover:text-white font-bold text-xs sm:text-sm flex items-center gap-2 transition whitespace-nowrap';
        btn.setAttribute('data-tip', 'TikFlow Uploader — Bản Web đầy đủ 7 tab y như App Desktop');
        btn.innerHTML = `
            <i class="fa-solid fa-rocket text-orange-400"></i>
            <span>TikFlow Uploader</span>
            <span id="tuNavActiveBadge" class="hidden px-1.5 py-0.5 rounded-md bg-orange-950 border border-orange-500/60 text-orange-300 font-mono text-[11px] font-extrabold tabular-nums">0</span>
        `;
        btn.onclick = () => window.switchMainWorkspaceTab('tiktok_uploader');
        tabsWrap.appendChild(btn);
    }

    // ── Inject Full Desktop-Clone Shell ─────────────────────────────────
    const mainEl = document.querySelector('main');
    if (mainEl && !byId('tiktokUploaderWorkspace')) {
        const sec = document.createElement('section');
        sec.id = 'tiktokUploaderWorkspace';
        sec.className = 'hidden mt-2';
        sec.style.cssText = 'width: min(99.2vw, 1920px); margin-left: calc((100% - min(99.2vw, 1920px)) / 2);';
        sec.innerHTML = `
            <div id="tfToast" class="hidden"></div>

            <div class="tf-shell">
                <!-- EXACT TOP HEADER BAR -->
                <div class="tf-topbar px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2.5">
                        <div class="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-500 via-indigo-600 to-purple-700 border border-cyan-300/60 flex items-center justify-center shadow-lg">
                            <span class="font-black text-lg text-amber-300 leading-none">T</span>
                        </div>
                        <div>
                            <div class="flex items-center gap-2">
                                <span class="font-extrabold text-[17px] text-[#ffd43b] tracking-tight leading-tight">TikFlow Uploader</span>
                                <span id="tfHostStatusPill" class="px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-amber-950/90 border border-amber-500/60 text-amber-200">Đang tự kết nối máy chủ…</span>
                                <select id="tfAgentPicker" aria-label="Máy chạy TikFlow" class="hidden max-w-[180px] rounded-md border border-blue-500/60 bg-slate-900 px-2 py-1 text-xs text-white"></select>
                            </div>
                            <div class="text-[11px] text-slate-300/80 leading-none mt-0.5">TikTok automation</div>
                        </div>
                    </div>

                    <div id="tfTopbarStudioTabsSlot" class="hidden items-center justify-center flex-shrink-0"></div>

                    <div class="flex flex-wrap items-center gap-2">
                        <button type="button" id="tfTopPiaBtn" class="h-[40px] min-w-[156px] px-3.5 rounded-xl bg-gradient-to-r from-[#2563eb] to-[#1d4ed8] border border-sky-300/60 text-white flex items-center justify-center gap-2 shadow-md hover:brightness-110 transition">
                            <span class="w-5 h-5 rounded-md bg-emerald-500/25 border border-emerald-400/60 flex items-center justify-center text-emerald-300 text-xs shrink-0"><i class="fa-solid fa-lock"></i></span>
                            <div class="text-left leading-tight">
                                <div class="text-[11px] font-extrabold">PIA/SOCKS5</div>
                                <div id="tfTopPiaSub" class="text-[10px] text-sky-100 font-semibold">Sẵn sàng</div>
                            </div>
                        </button>
                        <button type="button" id="tfTopLoginBtn" class="h-[40px] min-w-[156px] px-3.5 rounded-xl bg-gradient-to-r from-[#3b82f6] to-[#6366f1] border border-indigo-300/60 text-white font-extrabold text-xs flex items-center justify-center gap-1.5 shadow-md hover:brightness-110 transition">
                            <i class="fa-solid fa-user-secret text-slate-900"></i>
                            <span>Đăng nhập TikTok</span>
                        </button>
                        <button type="button" id="tfTopRunGroupBtn" class="h-[40px] min-w-[156px] px-3.5 rounded-xl bg-gradient-to-r from-[#f97316] to-[#f59e0b] border border-amber-200/80 text-white font-extrabold text-xs flex items-center justify-center gap-2 shadow-lg hover:brightness-110 transition">
                            <span id="tfTopRunGroupLabel" class="inline-flex items-center gap-2">Chạy nhóm: Tất cả</span>
                        </button>
                    </div>
                </div>

                <!-- BODY: LEFT 7-TAB SIDEBAR + RIGHT CONTENT -->
                <div class="flex min-h-[640px]">
                    <!-- EXACT 7-TAB LEFT SIDEBAR -->
                    <aside class="tf-sidebar p-2 flex flex-col gap-1.5 shrink-0">
                        <button type="button" data-tf-nav="dashboard" class="tf-nav-btn active">
                            <span class="text-base leading-none">🏠</span><span>Dashboard</span>
                        </button>
                        <button type="button" data-tf-nav="stats" class="tf-nav-btn">
                            <span class="text-base leading-none">📊</span><span>Thống kê</span>
                        </button>
                        <button type="button" data-tf-nav="youtube_watch" class="tf-nav-btn">
                            <span class="text-base leading-none">📤</span><span>Theo dõi<br>và upload</span>
                        </button>
                        <button type="button" data-tf-nav="check_dup" class="tf-nav-btn">
                            <span class="text-base leading-none">🔍</span><span>Check trùng</span>
                        </button>
                        <button type="button" data-tf-nav="auto_dedup" class="tf-nav-btn">
                            <span class="text-base leading-none">🛡️</span><span>Tự động<br>quản lý</span>
                        </button>
                        <button type="button" data-tf-nav="calendar" class="tf-nav-btn">
                            <span class="text-base leading-none">📅</span><span>Lịch đăng</span>
                        </button>
                        <button type="button" data-tf-nav="settings" class="tf-nav-btn">
                            <span class="text-base leading-none">⚙️</span><span>Cài đặt</span>
                        </button>

                        <div class="mt-auto pt-3 border-t border-slate-800/90 space-y-1.5">
                            <button type="button" id="tfSidebarMonitorBtn" class="w-full px-1 py-2 rounded-lg bg-cyan-950/90 hover:bg-cyan-900 border border-cyan-500/50 text-cyan-200 text-[11px] font-extrabold flex flex-nowrap items-center justify-center gap-1 whitespace-nowrap">
                                <span class="shrink-0" aria-hidden="true">📺</span><span class="whitespace-nowrap">Màn hình up</span>
                                <span id="tfSidebarRunCnt" class="hidden shrink-0 px-1 rounded bg-emerald-600 text-white text-[10px]">0</span>
                            </button>
                            <div id="tfSidebarHardware" class="text-[10px] text-slate-400 px-1 leading-tight"></div>
                        </div>
                    </aside>

                    <!-- RIGHT MAIN WORKSPACE -->
                    <div class="flex-1 min-w-0 bg-[#141118] p-2.5 flex flex-col gap-2.5">
                        <section id="tfRemoteOfflineBanner" class="hidden rounded-xl border border-cyan-500/40 bg-[#131424] p-4 space-y-3 text-xs text-slate-300" aria-labelledby="tfClientSetupTitle">
                            <h2 id="tfClientSetupTitle" class="font-extrabold text-sm text-cyan-300">Cài đặt TikFlow trên máy khách</h2>
                            <p>Tải và chạy các thành phần trên PC Windows dùng để upload. Nếu đang thử tài khoản khách trên máy dev, dùng Windows Sandbox hoặc tài khoản Windows riêng.</p>
                            <ol class="grid grid-cols-1 lg:grid-cols-2 gap-2 list-none">
                                <li class="rounded-lg border border-slate-700 bg-slate-950/60 p-3 space-y-2">
                                    <div class="flex flex-wrap items-center justify-between gap-2">
                                        <h3 class="font-extrabold text-white">1. Web Agent</h3>
                                        <span id="tfSetupAgentStatus" class="font-bold text-cyan-300" aria-live="polite"></span>
                                    </div>
                                    <p>Tải và chạy file BAT của tài khoản này. BAT tải bộ Agent (127 MB) và ghép máy với tài khoản. Khi máy báo <strong>Online</strong>, giữ Agent chạy nền để sử dụng Uploader.</p>
                                    <div id="tfSetupDownloadAgent"><button type="button" id="tfBannerDownloadBat" class="tf-btn bg-emerald-700">⬇ Tải Web Agent (.bat)</button></div>
                                </li>
                                <li class="rounded-lg border border-slate-700 bg-slate-950/60 p-3 space-y-2">
                                    <div class="flex flex-wrap items-center justify-between gap-2">
                                        <h3 class="font-extrabold text-white">2. Fingerprint Chromium và ChromeDriver</h3>
                                        <span id="tfSetupBrowserStatus" class="font-bold text-cyan-300" aria-live="polite"></span>
                                    </div>
                                    <p>Khi máy báo Online, chọn đúng máy rồi bấm <strong>Tải Chromium</strong>. Agent cài cả Chromium v150 và ChromeDriver (khoảng 213 MB).</p>
                                    <button type="button" id="tfSetupInstallBrowser" disabled class="tf-btn bg-cyan-700 disabled:opacity-50 disabled:cursor-not-allowed">⬇ Tải Chromium</button>
                                </li>
                                <li class="rounded-lg border border-slate-700 bg-slate-950/60 p-3 space-y-2">
                                    <h3 class="font-extrabold text-white">3. Đăng nhập TikTok và thử upload</h3>
                                    <p>Trong <strong>Dashboard</strong>, thêm kênh, bấm <strong>Mở</strong> cạnh kênh và đăng nhập TikTok trên máy khách. Sau đó chọn thư mục có video trên máy đó và thử upload.</p>
                                </li>
                                <li class="rounded-lg border border-slate-700 bg-slate-950/60 p-3 space-y-2">
                                    <div class="flex flex-wrap items-center justify-between gap-2">
                                        <h3 class="font-extrabold text-white">FFmpeg và FFprobe</h3>
                                        <span id="tfSetupFfmpegStatus" class="font-bold text-cyan-300" aria-live="polite"></span>
                                    </div>
                                    <p>Cài trên máy khách nếu cần ghép hình và tiếng khi tải video nguồn hoặc khi dùng chức năng render. Sau khi máy Online, bấm tải để Agent cài cả hai.</p>
                                    <button type="button" id="tfSetupInstallFfmpeg" disabled class="tf-btn bg-cyan-700 disabled:opacity-50 disabled:cursor-not-allowed">⬇ Tải FFmpeg và FFprobe</button>
                                </li>
                                <li class="rounded-lg border border-slate-700 bg-slate-950/60 p-3 space-y-2">
                                    <div class="flex flex-wrap items-center justify-between gap-2">
                                        <h3 class="font-extrabold text-white">Render Engine</h3>
                                        <span id="tfSetupRenderStatus" class="font-bold text-cyan-300" aria-live="polite"></span>
                                    </div>
                                    <p>Tải và chạy bộ cài trên máy chạy Web Agent. Bộ cài tự tải Render Engine Native D3D (245 MB) và cài vào đúng thư mục.</p>
                                    <a href="${renderEngineDownload}" download class="tf-btn bg-indigo-700">⬇ Tải Setup Render Engine</a>
                                </li>
                                <li class="rounded-lg border border-slate-700 bg-slate-950/60 p-3 space-y-2">
                                    <div class="flex flex-wrap items-center justify-between gap-2">
                                        <h3 class="font-extrabold text-white">yt-dlp</h3>
                                        <span id="tfSetupYtdlpStatus" class="font-bold text-cyan-300" aria-live="polite"></span>
                                    </div>
                                    <p>Dùng để tải nguồn YouTube. Bản Web Agent cài qua BAT đã có sẵn yt-dlp.</p>
                                </li>
                            </ol>
                        </section>

                        <!-- EXACT 6 SUMMARY STAT CARDS (Dashboard & Thống kê) -->
                        <div id="tfSummaryCards" class="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2">
                            <div class="tf-stat-card" style="background:linear-gradient(135deg,#132145 0%,#10172f 100%);border-color:#2b4c8c;">
                                <div class="w-9 h-9 rounded-lg bg-blue-500/20 border border-blue-400/40 flex items-center justify-center text-lg shrink-0">🪪</div>
                                <div class="min-w-0">
                                    <div class="text-[11px] font-bold text-slate-200 truncate">Tổng tài khoản</div>
                                    <div id="tfStatTotal" class="text-xl font-black text-white leading-tight">0</div>
                                    <div id="tfStatTotalSub" class="text-[10px] text-slate-400 truncate">0/0 kênh có profile Chrome Pro</div>
                                </div>
                            </div>
                            <div class="tf-stat-card" style="background:linear-gradient(135deg,#0f2a1d 0%,#101b16 100%);border-color:#246b47;">
                                <div class="w-9 h-9 rounded-lg bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-lg shrink-0">⚡</div>
                                <div class="min-w-0">
                                    <div class="text-[11px] font-bold text-slate-200 truncate">Đang hoạt động</div>
                                    <div id="tfStatActive" class="text-xl font-black text-white leading-tight">0</div>
                                    <div id="tfStatActiveSub" class="text-[10px] text-slate-400 truncate">Đã quét 0/0 kênh</div>
                                </div>
                            </div>
                            <div class="tf-stat-card" style="background:linear-gradient(135deg,#25163f 0%,#161227 100%);border-color:#5d3b9e;">
                                <div class="w-9 h-9 rounded-lg bg-purple-500/20 border border-purple-400/40 flex items-center justify-center text-lg shrink-0">💰</div>
                                <div class="min-w-0">
                                    <div class="text-[11px] font-bold text-slate-200 truncate">Balance</div>
                                    <div id="tfStatBalance" class="text-xl font-black text-white leading-tight">$0.00</div>
                                    <div id="tfStatBalanceSub" class="text-[10px] text-slate-400 truncate">Đã cộng 0/0 kênh</div>
                                </div>
                            </div>
                            <div class="tf-stat-card" style="background:linear-gradient(135deg,#0f2933 0%,#101a20 100%);border-color:#236c7d;">
                                <div class="w-9 h-9 rounded-lg bg-cyan-500/20 border border-cyan-400/40 flex items-center justify-center text-lg shrink-0">📊</div>
                                <div class="min-w-0">
                                    <div class="text-[11px] font-bold text-slate-200 truncate">Views 30 ngày</div>
                                    <div id="tfStatViews30" class="text-xl font-black text-white leading-tight">0</div>
                                    <div id="tfStatViews30Sub" class="text-[10px] text-slate-400 truncate">30 ngày gần nhất của 0/0 kênh</div>
                                </div>
                            </div>
                            <div class="tf-stat-card" style="background:linear-gradient(135deg,#331429 0%,#1c1118 100%);border-color:#842e64;">
                                <div class="w-9 h-9 rounded-lg bg-pink-500/20 border border-pink-400/40 flex items-center justify-center text-lg shrink-0">💗</div>
                                <div class="min-w-0">
                                    <div class="text-[11px] font-bold text-slate-200 truncate">Tổng lượt thích</div>
                                    <div id="tfStatLikes" class="text-xl font-black text-white leading-tight">0</div>
                                    <div class="text-[10px] text-slate-400 truncate">Tất cả video đã quét</div>
                                </div>
                            </div>
                            <div class="tf-stat-card" style="background:linear-gradient(135deg,#381817 0%,#1e1212 100%);border-color:#8d3834;">
                                <div class="w-9 h-9 rounded-lg bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-lg shrink-0">⚠️</div>
                                <div class="min-w-0">
                                    <div class="text-[11px] font-bold text-slate-200 truncate">Vi phạm</div>
                                    <div id="tfStatViolations" class="text-xl font-black text-white leading-tight">0</div>
                                    <div class="text-[10px] text-slate-400 truncate">Phát hiện khi quét</div>
                                </div>
                            </div>
                        </div>

                        <!-- ══════════════════ PAGE 1: DASHBOARD ══════════════════ -->
                        <div id="tfPageDashboard" class="tf-panel p-2.5 flex flex-col gap-1.5">
                            <!-- Exact 2-row Dashboard Toolbar -->
                            <div class="space-y-1.5 pb-1.5 border-b border-[#3a2e28]">
                                <!-- Row 1: Group/Proxy (Left) + All 8 Action Buttons incl. Tiện ích flush Right -->
                                <div class="flex flex-wrap xl:flex-nowrap items-center justify-between gap-1.5">
                                    <div class="flex flex-wrap items-center gap-1 min-w-0">
                                        <span class="text-[11.5px] font-semibold text-amber-200/85 mr-0.5 whitespace-nowrap">Quản lý TikTok</span>
                                        <button type="button" id="tfDashGroupBtn" class="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#284b8e] to-[#4c3b8e] border border-sky-400/60 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:brightness-110 transition cursor-pointer whitespace-nowrap">
                                            <span id="tfDashGroupFlag" class="inline-flex items-center shrink-0"></span>
                                            <span id="tfDashGroupText">Tất cả</span>
                                            <i class="fa-solid fa-chevron-down text-[9px] text-sky-200"></i>
                                        </button>
                                        <button type="button" data-tf-act="manage_groups" class="tf-btn !px-2 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#7c3aed,#5b21b6);">🗂 Quản lý nhóm</button>
                                        <button type="button" data-tf-act="assign_group" class="tf-btn !px-2 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#0d9488,#0f766e);">👥 Gán nhóm</button>
                                        <button type="button" data-tf-act="assign_folder" class="tf-btn !px-2 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#059669,#0d9488);">📂 Gán folder</button>
                                        <button type="button" data-tf-act="manage_proxy" class="tf-btn !px-2 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#0891b2,#0e7490);">🌐 Proxy</button>
                                    </div>
                                     <div id="tfDashToolsSlot" class="ml-auto min-w-0"><div id="tfAccountTools" class="flex flex-wrap items-center justify-end gap-1">
                                        <button type="button" id="tfAddAccountStats" data-tf-act="add_account" aria-controls="tfCustomDropdownMenu" aria-expanded="false" class="tf-btn !px-2 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#f97316,#ea580c);">🪪 Thêm TK</button>
                                        <button type="button" data-tf-check="all" class="tf-btn !px-2 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#3b82f6,#6366f1);">⚡ Check Tất Cả</button>
                                        <button type="button" data-tf-check="post" class="tf-btn !px-2 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#9333ea,#7e22ce);">📌 Check Post</button>
                                        <button type="button" data-tf-check="user" class="tf-btn !px-2 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#0284c7,#0e7490);">🪪 Check User</button>
                                        <button type="button" data-tf-check="stats" class="tf-btn !px-2 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#0d9488,#047857);">👥 Stats Kênh</button>
                                        <button type="button" data-tf-check="balance" class="tf-btn !px-2 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#047857,#065f46);">💰 Check Số Dư</button>
                                        <button type="button" data-tf-act="export_txt" class="tf-btn !px-2 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#9333ea,#db2777);">📤 Xuất TXT</button>
                                        <button type="button" id="tfBtnUtilitiesDash" class="tf-btn !px-2.5 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#92400e,#78350f);">⚙️ Tiện ích ▼</button>
                                     </div></div>
                                </div>

                                <!-- Row 2: Search (Left) + Delete/Cache Checkboxes & Số luồng upload on same row (Right) -->
                                <div class="flex flex-wrap items-center justify-between gap-2">
                                    <div class="flex flex-wrap items-center gap-2">
                                        <span class="text-[13px] font-extrabold text-white">Danh sách tài khoản</span>
                                        <input id="tfDashSearch" type="search" placeholder="Tìm kênh, profile hoặc folder..." class="w-60 rounded-lg bg-[#14121d] border border-[#44383a] px-2.5 py-1 text-xs text-white placeholder-slate-400 outline-none focus:border-orange-400" />
                                        <span id="tfDashSelectedInfo" class="hidden text-[11px] font-bold text-orange-300"></span>
                                    </div>
                                     <div id="tfDashOptionsSlot" class="ml-auto min-w-0"><div id="tfFolderUploadOptions" class="flex flex-wrap items-center justify-end gap-2">
                                        <label class="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#161522] border border-slate-700 text-[11.5px] font-medium text-slate-200 cursor-pointer whitespace-nowrap">
                                            <input type="checkbox" id="tfChkDeleteAfter" class="accent-blue-500" />
                                            <span>Xóa video sau khi đăng</span>
                                        </label>
                                         <label class="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#161522] border border-slate-700 text-[11.5px] font-medium text-slate-200 cursor-pointer whitespace-nowrap" title="Áp dụng cho video upload từ folder">
                                             <input type="checkbox" id="tfChkOpenFolderMonitor" class="accent-blue-500" checked />
                                             <span>Mở bảng theo dõi upload</span>
                                         </label>
                                        <label class="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#161522] border border-slate-700 text-[11.5px] font-medium text-slate-200 cursor-pointer whitespace-nowrap">
                                            <input type="checkbox" id="tfChkOptimizeCache" class="accent-blue-500" />
                                            <span>Tối ưu cache sau khi hoàn tất kênh</span>
                                        </label>
                                        <div class="flex items-center gap-1.5">
                                            <span class="text-xs font-semibold text-slate-200 whitespace-nowrap">Số luồng upload:</span>
                                            <button type="button" id="tfSelParallelBtn" data-val="4" class="inline-flex items-center justify-between gap-2 rounded-lg bg-gradient-to-r from-[#6366f1] to-[#ea580c] border border-indigo-300/70 px-3 py-1 text-xs font-semibold text-white hover:brightness-110 transition cursor-pointer min-w-[92px]">
                                                <span id="tfSelParallelText">4 luồng</span>
                                                <i class="fa-solid fa-chevron-down text-[10px] text-white/90"></i>
                                            </button>
                                        </div>
                                     </div></div>
                                </div>
                            </div>

                            <!-- EXACT 14-Column Dashboard Table (exact 10 rows = 32px head + 10*52px = 552px) -->
                            <div class="overflow-x-auto overflow-y-auto max-h-[660px] custom-scrollbar rounded-lg border border-[#3c2f2a] bg-[#1b1514]">
                                <table class="tf-table w-full text-left border-collapse">
                                    <thead class="sticky top-0 z-10">
                                        <tr>
                                            <th id="tfDashSelAllTh" title="Click để chọn / bỏ chọn tất cả (hoặc giữ chuột kéo bôi đen nhiều dòng)" class="w-9 text-center cursor-pointer hover:text-amber-300 select-none">STT</th>
                                            <th class="w-11 text-center">Avatar</th>
                                            <th class="text-center">Kênh / Folder upload</th>
                                            <th class="text-center">Email</th>
                                            <th class="text-center">Trạng thái</th>
                                            <th class="text-center">PIA / Proxy: <span class="text-amber-300">Proxy</span></th>
                                            <th class="text-center">Follow</th>
                                            <th class="text-center">View 30d</th>
                                            <th class="text-center">Tổng View</th>
                                            <th class="text-center">Tổng Like</th>
                                            <th class="text-center">Tổng Video</th>
                                            <th class="text-center">File chờ up</th>
                                            <th class="text-center">Đăng hôm nay</th>
                                            <th class="text-center">Hành động</th>
                                        </tr>
                                    </thead>
                                    <tbody id="tfDashTbody"></tbody>
                                </table>
                            </div>
                            <div id="tfDashHiddenUploadLog" class="hidden mt-2 rounded-lg border border-[#414868] bg-[#11182b] px-2.5 py-1.5 font-mono text-[11px]">
                                <div id="tfDashHiddenUploadLogScroll" aria-label="Log upload ẩn" class="overflow-y-auto overflow-x-hidden custom-scrollbar"></div>
                            </div>
                        </div>

                        <!-- ══════════════════ PAGE 2: THỐNG KÊ ══════════════════ -->
                        <div id="tfPageStats" class="hidden tf-panel p-2.5 flex flex-col gap-2">
                            <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#3a2e28]">
                                <div class="flex flex-wrap items-center gap-1.5">
                                    <span class="text-[11.5px] font-semibold text-amber-200/85">Quản lý TikTok</span>
                                    <button type="button" id="tfStatsGroupBtn" class="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-[#284b8e] to-[#4c3b8e] border border-sky-400/60 px-3 py-1.5 text-xs font-semibold text-white hover:brightness-110 transition cursor-pointer">
                                        <span id="tfStatsGroupFlag" class="inline-flex items-center shrink-0"></span>
                                        <span id="tfStatsGroupText">Tất cả</span>
                                        <i class="fa-solid fa-chevron-down text-[10px] text-sky-200 ml-0.5"></i>
                                    </button>
                                    <button type="button" data-tf-act="manage_groups" class="tf-btn" style="background:linear-gradient(135deg,#7c3aed,#5b21b6);">🗂 Quản lý nhóm</button>
                                    <button type="button" data-tf-act="assign_group" class="tf-btn" style="background:linear-gradient(135deg,#0d9488,#0f766e);">👥 Gán nhóm</button>
                                    <button type="button" data-tf-act="assign_folder" class="tf-btn" style="background:linear-gradient(135deg,#059669,#0d9488);">📂 Gán folder</button>
                                </div>
                                <div class="flex flex-wrap items-center gap-1.5">
                                    <button type="button" id="tfAddAccountDash" data-tf-act="add_account" aria-controls="tfCustomDropdownMenu" aria-expanded="false" class="tf-btn" style="background:linear-gradient(135deg,#f97316,#ea580c);">🪪 Thêm TK</button>
                                    <button type="button" data-tf-check="stats" class="tf-btn" style="background:linear-gradient(135deg,#0284c7,#2563eb);">↻ Lấy dữ liệu</button>
                                    <button type="button" data-tf-check="bkt" class="tf-btn" style="background:linear-gradient(135deg,#16a34a,#15803d);">💵 Check BKT</button>
                                    <button type="button" data-tf-check="all" class="tf-btn" style="background:linear-gradient(135deg,#3b82f6,#6366f1);">⚡ Check Tất Cả</button>
                                    <button type="button" data-tf-check="post" class="tf-btn" style="background:linear-gradient(135deg,#9333ea,#7e22ce);">📌 Check Post</button>
                                    <button type="button" data-tf-check="user" class="tf-btn" style="background:linear-gradient(135deg,#0284c7,#0e7490);">🪪 Check User</button>
                                    <button type="button" data-tf-check="balance" class="tf-btn" style="background:linear-gradient(135deg,#047857,#065f46);">💰 Check Số Dư</button>
                                    <button type="button" data-tf-act="export_txt" class="tf-btn" style="background:linear-gradient(135deg,#9333ea,#db2777);">📤 Xuất TXT</button>
                                    <button type="button" id="tfBtnUtilitiesStats" class="tf-btn" style="background:linear-gradient(135deg,#92400e,#78350f);">⚙️ Tiện ích ▼</button>
                                </div>
                            </div>
                            <div class="overflow-x-auto overflow-y-auto max-h-[594px] custom-scrollbar rounded-lg border border-[#3c2f2a] bg-[#1b1514]">
                                <table class="tf-table w-full text-center border-collapse">
                                    <thead class="sticky top-0 z-10">
                                        <tr>
                                            <th id="tfStatsSelAllTh" title="Click để chọn / bỏ chọn tất cả (hoặc giữ chuột kéo bôi đen nhiều dòng)" class="text-center w-9 cursor-pointer hover:text-amber-300 select-none">STT</th>
                                            <th class="text-center w-11">Avatar</th>
                                            <th class="text-center min-w-[115px]">Kênh / User</th>
                                            <th class="text-center min-w-[155px] max-w-[155px]">Email</th>
                                            <th class="text-center min-w-[116px]">Trạng thái</th>
                                            <th class="text-center min-w-[68px]">Follow</th>
                                            <th class="text-center min-w-[78px]">Vi phạm</th>
                                            <th class="text-center min-w-[96px]">View 30d</th>
                                            <th class="text-center min-w-[72px]">$Earned</th>
                                            <th class="text-center min-w-[76px]">$Balance</th>
                                            <th class="text-center min-w-[62px]">RPM</th>
                                            <th class="text-center min-w-[66px]">QG</th>
                                            <th class="text-center min-w-[104px]">XMDT</th>
                                            <th class="text-center min-w-[135px]">Note</th>
                                            <th class="text-center w-[80px] min-w-[80px] max-w-[80px]">Kháng BKT</th>
                                            <th class="text-center min-w-[105px]">Re.Apply</th>
                                            <th class="text-center min-w-[104px]">Paypal</th>
                                        </tr>
                                    </thead>
                                    <tbody id="tfStatsTbody"></tbody>
                                </table>
                            </div>
                        </div>

                        <!-- ══════════════════ PAGE 3: THEO DÕI VÀ UPLOAD ══════════════════ -->
                        <div id="tfPageYoutube" class="hidden tf-panel p-2.5 flex flex-col gap-2">
                             <div id="tfYoutubeToolbar" class="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#3a2e28]">
                                <div class="flex flex-wrap items-center gap-2 min-w-0">
                                    <div class="flex flex-wrap items-center gap-1">
                                        <span class="text-[11.5px] font-semibold text-amber-200/85 mr-0.5 whitespace-nowrap">Quản lý TikTok</span>
                                        <button type="button" id="tfYtGroupBtn" class="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#284b8e] to-[#4c3b8e] border border-sky-400/60 px-2.5 py-1 text-[11.5px] font-semibold text-white hover:brightness-110 transition cursor-pointer whitespace-nowrap">
                                            <span id="tfYtGroupFlag" class="inline-flex items-center shrink-0"></span>
                                            <span id="tfYtGroupText">Tất cả</span>
                                            <i class="fa-solid fa-chevron-down text-[9px] text-sky-200" aria-hidden="true"></i>
                                        </button>
                                        <button type="button" data-tf-act="manage_groups" class="tf-btn !px-2 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#7c3aed,#5b21b6);">🗂 Quản lý nhóm</button>
                                        <button type="button" data-tf-act="assign_group" class="tf-btn !px-2 !py-1 !text-[11.5px]" style="background:linear-gradient(135deg,#0d9488,#0f766e);">👥 Gán nhóm</button>
                                    </div>
                                    <h3 class="text-sm font-extrabold text-white leading-tight">Theo dõi và upload <span id="tfYtCount" class="text-xs font-bold text-cyan-300 ml-1"></span></h3>
                                </div>
                                 <div class="ml-auto flex flex-wrap justify-end items-center gap-1.5">
                                     <button type="button" id="tfYtStartAllBtn" class="tf-btn" style="background:linear-gradient(135deg,#059669,#047857);">📡 Theo dõi tất cả</button>
                                    <button type="button" id="tfYtStopAllBtn" class="tf-btn" style="background:linear-gradient(135deg,#dc2626,#991b1b);">⏹ Dừng theo dõi</button>
                                     <details class="tf-yt-menu tf-yt-config-menu" name="tf-youtube-toolbar">
                                         <summary class="tf-btn">Cấu hình <i class="fa-solid fa-chevron-down text-[9px]" aria-hidden="true"></i></summary>
                                         <div class="tf-yt-popover tf-yt-popover-small grid gap-1.5">
                                             <button type="button" id="tfYtOpenEditorBtn" class="tf-btn" style="background:linear-gradient(135deg,#7c3aed,#4f46e5);">🎬 Mở Editer Auto Pro</button>
                                             <button type="button" id="tfYtQuickPresetBtn" class="tf-btn" style="background:linear-gradient(135deg,#f97316,#ea580c);">⚡ Tạo cấu hình nhanh</button>
                                         </div>
                                     </details>
                                     <details class="tf-yt-menu tf-yt-account-menu" name="tf-youtube-toolbar">
                                         <summary class="tf-btn">Tài khoản <i class="fa-solid fa-chevron-down text-[9px]" aria-hidden="true"></i></summary>
                                         <div id="tfYoutubeToolsSlot" class="tf-yt-popover"></div>
                                     </details>
                                     <details class="tf-yt-menu tf-yt-upload-menu" name="tf-youtube-toolbar">
                                         <summary class="tf-btn">Tùy chọn upload <i class="fa-solid fa-chevron-down text-[9px]" aria-hidden="true"></i></summary>
                                         <div id="tfYoutubeOptionsSlot" class="tf-yt-popover"></div>
                                     </details>
                                </div>
                            </div>
                            <div class="overflow-x-auto overflow-y-auto max-h-[660px] custom-scrollbar rounded-lg border border-[#3c2f2a] bg-[#1b1514]">
                                <table class="tf-table w-full text-left border-collapse">
                                    <thead class="sticky top-0 z-10">
                                        <tr>
                                             <th id="tfYtSelectAll" title="Chọn hoặc bỏ chọn tất cả các dòng" class="text-center cursor-pointer select-none hover:text-amber-300">STT</th>
                                            <th class="text-center">Avatar</th>
                                            <th>Kênh / Link theo dõi</th>
                                            <th class="text-center">Trạng thái</th>
                                            <th class="text-center">Theo dõi</th>
                                            <th class="text-center">Định dạng</th>
                                            <th class="text-center">Quy trình</th>
                                            <th class="text-center">Bot Telegram</th>
                                            <th>Cấu hình</th>
                                            <th class="text-center">Hành động</th>
                                        </tr>
                                    </thead>
                                    <tbody id="tfYtTbody"></tbody>
                                </table>
                            </div>
                        </div>

                        <!-- ══════════════════ PAGE 4: CHECK TRÙNG ══════════════════ -->
                        <div id="tfPageCheckDup" class="hidden flex-1 min-w-0"><div id="tfDupGroupBoard"></div></div>

                        <!-- ══════════════════ PAGE 5: TỰ ĐỘNG QUẢN LÝ (AUTO DEDUP + GIÁM SÁT LIVE) ══════════════════ -->
                        <div id="tfPageAutoDedup" class="hidden tf-panel p-4 flex-1 flex flex-col gap-3">
                            <div class="order-last flex justify-end" id="tfAutoSubtabs">
                                <div class="flex items-center gap-1.5">
                                    <button type="button" data-tf-autotab="dedup" class="tf-auto-subtab px-3 py-1.5 rounded-lg text-xs font-extrabold bg-cyan-600 text-white">🛡️ Tự động quản lý</button>
                                    <button type="button" data-tf-autotab="monitor" class="tf-auto-subtab px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-800 text-slate-300">👁 Giám sát Chrome Live &amp; Logs</button>
                                </div>
                            </div>

                            <!-- SUB-PANEL 5A: AUTO DEDUP -->
                            <div id="tfAutoPanel_dedup" class="space-y-3">
                                <section class="tf-dd-card">
                                    <div class="tf-dd-head">
                                        <div class="tf-dd-title"><span aria-hidden="true">🛡️</span><div><h3>Tự động quản lý</h3><p>Cập nhật View, Gậy, Tiền/BKT theo chu kỳ · Tự kháng mất FYP · Phát hiện video trùng dưới 48 giờ</p></div></div>
                                        <div class="tf-dd-controls">
                                            <label class="tf-dd-tile"><span>⏻ KÍCH HOẠT</span><span class="tf-dd-toggle"><input type="checkbox" id="tfDedupEnabled" role="switch"><span>Đang tắt</span></span></label>
                                            <label class="tf-dd-tile"><span>⚖️ TỰ KHÁNG FYP</span><span class="tf-dd-toggle"><input type="checkbox" id="tfDedupAppeal" role="switch"><span>Đang bật</span></span></label>
                                            <label class="tf-dd-tile"><span>◷ CHU KỲ CHECK</span><select id="tfDedupInterval"></select></label>
                                            <label class="tf-dd-tile"><span>🗑 KHI TRÙNG</span><select id="tfDedupAction"><option value="delete">Xoá video</option><option value="hide">Ẩn (chỉ mình tôi)</option><option value="friends" hidden>Chuyển Bạn bè</option><option value="log_only" hidden>Chỉ ghi log</option></select></label>
                                        </div>
                                    </div>
                                    <div class="tf-dd-banner">🛡️ Tự động quản lý: Tự động check View, Gậy, Tiền/BKT khi tới chu kỳ · Tự kháng FYP: Tự động khiếu nại video mất FYP</div>
                                </section>
                                <section class="tf-dd-card">
                                    <div class="tf-dd-bar">
                                        <div>Danh sách theo dõi <span id="tfDedupWatchCount" class="tf-dd-count">0</span></div>
                                        <div class="tf-dd-buttons">
                                            <button type="button" id="tfDedupGroupBtn" class="tf-btn tf-dd-group">Chọn nhóm ▾</button>
                                            <button type="button" id="tfDedupAddGroup" class="tf-btn bg-indigo-600">+ Thêm nick</button>
                                            <button type="button" id="tfDedupShowLogs" class="tf-btn bg-teal-700">📋 Nhật ký tự động</button>
                                            <button type="button" id="tfDedupRunAll" class="tf-btn bg-orange-600">🚀 Chạy ngay tất cả</button>
                                            <button type="button" id="tfDedupRemoveAll" class="tf-btn tf-dd-remove">🗑 Xoá tất cả</button>
                                        </div>
                                    </div>

                                <div id="tfDedupWatchScroll" class="box-border overflow-auto overscroll-contain custom-scrollbar rounded-lg border border-[#3c2f2a] bg-[#1b1514]">
                                    <table class="tf-table w-full text-left border-collapse">
                                        <thead class="sticky top-0 z-10">
                                            <tr>
                                                <th>User</th><th>Tên kênh</th><th>Check gần nhất</th><th>Lịch kế</th><th>Đã xoá</th><th>Trạng thái</th><th>Thao tác</th>
                                            </tr>
                                        </thead>
                                        <tbody id="tfDedupWatchTbody"></tbody>
                                    </table>
                                </div>

                                </section>
                            </div>

                            <!-- SUB-PANEL 5B: LIVE CHROME MONITOR & SYSTEM LOGS -->
                            <div id="tfAutoPanel_monitor" class="hidden space-y-3">
                                <div class="flex items-center justify-end gap-2">
                                    <button type="button" id="tfAutoRefreshFrames" class="tf-btn" style="background:linear-gradient(135deg,#0891b2,#2563eb);">📷 Chụp trình duyệt</button>
                                    <button type="button" id="tfAutoStopAll" class="tf-btn" style="background:linear-gradient(135deg,#dc2626,#991b1b);">⏹ Dừng tất cả</button>
                                </div>
                                <div id="tfAutoBrowserGrid" class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3"></div>
                                <div class="rounded-xl bg-[#0c0d14] border border-slate-800 p-3 space-y-2">
                                    <div class="flex items-center justify-between">
                                        <span class="text-xs font-extrabold text-cyan-300">Nhật ký hệ thống realtime</span>
                                        <div class="flex items-center gap-2">
                                            <select id="tfAutoLogFilter" class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-[11px] text-white"></select>
                                            <button type="button" id="tfAutoClearLogs" class="px-2 py-1 rounded bg-slate-800 text-[11px] text-slate-300 font-bold">Xóa log</button>
                                        </div>
                                    </div>
                                    <div id="tfAutoLogBox" class="h-64 overflow-y-auto custom-scrollbar font-mono text-[11px] space-y-1"></div>
                                </div>
                            </div>
                        </div>

                        <!-- ══════════════════ PAGE 6: LỊCH ĐĂNG (CALENDAR SCHEDULER + TIẾN ĐỘ) ══════════════════ -->
                        <div id="tfPageCalendar" class="hidden tf-panel p-4 flex-1 flex flex-col gap-3">
                            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-[#3a2e28] pb-3">
                                <div>
                                    <h3 class="text-base font-extrabold text-white">📅 Lịch đăng tự động &amp; Tiến độ hôm nay</h3>
                                    <p class="text-xs text-slate-400">Hẹn giờ tự động chạy upload theo ngày/thứ/giờ ngay trên máy chủ (đóng trình duyệt web vẫn tự chạy đúng giờ).</p>
                                </div>
                                <div class="flex items-center gap-2">
                                    <button type="button" id="tfCalRunRemaining" class="tf-btn" style="background:linear-gradient(135deg,#f97316,#ea580c);">▶ Chạy các kênh chưa đủ chỉ tiêu</button>
                                    <button type="button" id="tfCalStopAll" class="tf-btn" style="background:linear-gradient(135deg,#dc2626,#991b1b);">⏹ Dừng tất cả</button>
                                </div>
                            </div>

                            <!-- Form thêm lịch hẹn giờ -->
                            <div class="rounded-xl bg-[#131424] border border-cyan-500/35 p-3 space-y-2.5 text-xs">
                                <div class="font-extrabold text-cyan-300">⏰ Tạo lịch hẹn giờ đăng tự động</div>
                                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 items-end">
                                    <label class="space-y-1"><span class="text-slate-400">Tên lịch</span><input id="tfSchName" placeholder="VD: Đăng sáng nhóm Mỹ" class="w-full rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <div class="space-y-1"><span class="text-slate-400">Phạm vi</span><select id="tfSchTargetType" class="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1.5 text-white"><option value="group">Theo Nhóm</option><option value="channel">1 Kênh cụ thể</option></select></div>
                                    <div id="tfSchGrpWrap" class="space-y-1"><span class="text-slate-400">Chọn nhóm</span><select id="tfSchGroup" class="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1.5 text-white"></select></div>
                                    <div id="tfSchChWrap" class="hidden space-y-1"><span class="text-slate-400">Chọn kênh</span><select id="tfSchChannel" class="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1.5 text-white"></select></div>
                                    <div class="space-y-1"><span class="text-slate-400">Lặp lại</span><select id="tfSchMode" class="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1.5 text-white"><option value="daily">Hàng ngày</option><option value="weekly">Theo thứ</option><option value="once">1 lần (chọn ngày)</option></select></div>
                                    <label class="space-y-1"><span class="text-slate-400">Giờ chạy (HH:MM)</span><input id="tfSchTime" type="time" value="09:00" class="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1.5 text-white font-mono" /></label>
                                    <button type="button" id="tfSchAddBtn" class="tf-btn py-2" style="background:linear-gradient(135deg,#0ea5e9,#2563eb);">+ Thêm lịch</button>
                                </div>
                                <div class="flex flex-wrap items-center gap-3 pt-1">
                                    <div id="tfSchDateWrap" class="hidden flex items-center gap-1.5">
                                        <span class="text-slate-400">Ngày chạy:</span>
                                        <input id="tfSchDate" type="date" class="rounded bg-slate-950 border border-slate-700 px-2 py-1 text-white" />
                                    </div>
                                    <div id="tfSchWeekWrap" class="hidden flex flex-wrap items-center gap-2">
                                        <span class="text-slate-400">Chọn thứ:</span>
                                        <label><input type="checkbox" class="tf-sch-wd accent-cyan-500" value="1" checked /> T2</label>
                                        <label><input type="checkbox" class="tf-sch-wd accent-cyan-500" value="2" checked /> T3</label>
                                        <label><input type="checkbox" class="tf-sch-wd accent-cyan-500" value="3" checked /> T4</label>
                                        <label><input type="checkbox" class="tf-sch-wd accent-cyan-500" value="4" checked /> T5</label>
                                        <label><input type="checkbox" class="tf-sch-wd accent-cyan-500" value="5" checked /> T6</label>
                                        <label><input type="checkbox" class="tf-sch-wd accent-cyan-500" value="6" checked /> T7</label>
                                        <label><input type="checkbox" class="tf-sch-wd accent-cyan-500" value="7" checked /> CN</label>
                                    </div>
                                    <label class="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                                        <input type="checkbox" id="tfSchRender" class="accent-amber-500" />
                                        <span>Render trước khi đăng</span>
                                    </label>
                                </div>
                            </div>

                            <!-- Danh sách lịch đã hẹn -->
                            <div id="tfScheduleList" class="space-y-1.5 max-h-48 overflow-y-auto custom-scrollbar"></div>

                            <div class="text-xs font-extrabold text-amber-300 pt-1 border-t border-slate-800">📊 Tiến độ đăng hôm nay từng kênh</div>
                            <div id="tfCalendarGrid" class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 overflow-y-auto max-h-[340px] custom-scrollbar"></div>
                        </div>

                        <!-- ══════════════════ PAGE 7: CÀI ĐẶT (ĐỦ 5 TAB CON Y NHƯ TOOL + PRESET RENDER) ══════════════════ -->
                        <div id="tfPageSettings" class="hidden tf-panel flex-1 flex overflow-hidden min-h-[640px]">
                            <!-- Sub-sidebar bên trái của Cài đặt (y như TikTokManagerSettingsDialog) -->
                            <div class="w-44 shrink-0 bg-[#111322] border-r border-slate-800 p-2.5 flex flex-col gap-1.5">
                                <div class="text-[11px] font-extrabold text-amber-300 px-2 py-1 uppercase tracking-wider">Cài đặt hệ thống</div>
                                <button type="button" data-tf-settab="download" class="tf-set-tab w-full text-left px-3 py-2 rounded-lg text-xs font-bold transition bg-cyan-700/80 text-white">📥 Tải video</button>
                                <button type="button" data-tf-settab="proxy" class="tf-set-tab w-full text-left px-3 py-2 rounded-lg text-xs font-bold transition text-slate-300 hover:bg-slate-800">🌐 Proxy / Tải</button>
                                <button type="button" data-tf-settab="backup" class="tf-set-tab w-full text-left px-3 py-2 rounded-lg text-xs font-bold transition text-slate-300 hover:bg-slate-800">💾 Backup tự động</button>
                                <button type="button" data-tf-settab="update" class="tf-set-tab w-full text-left px-3 py-2 rounded-lg text-xs font-bold transition text-slate-300 hover:bg-slate-800">🔄 Cập nhật</button>
                                <button type="button" data-tf-settab="maintenance" class="tf-set-tab w-full text-left px-3 py-2 rounded-lg text-xs font-bold transition text-slate-300 hover:bg-slate-800">🛠️ Bảo trì</button>
                                <div class="mt-auto pt-2 border-t border-slate-800">
                                    <button type="button" id="tfSetSaveBtn" class="w-full tf-btn py-2" style="background:linear-gradient(135deg,#2563eb,#7c3aed);">💾 Lưu tất cả cài đặt</button>
                                </div>
                            </div>

                            <!-- Nội dung từng tab con của Cài đặt -->
                            <div class="flex-1 min-w-0 p-4 overflow-y-auto max-h-[680px] custom-scrollbar space-y-4">
                                <!-- SUB-TAB 1: 📥 Tải video -->
                                <div id="tfSetPanel_download" class="space-y-4">
                                    <div>
                                        <h3 class="text-base font-extrabold text-white">📥 Tải video (Download)</h3>
                                        <p class="text-xs text-slate-400">Cấu hình thư mục lưu trữ, YouTube API Keys, Telegram và phân chia 2 chế độ tải video chuẩn.</p>
                                    </div>
                                    <div class="rounded-xl bg-[#131424] border border-slate-700/80 p-4 space-y-3">
                                        <div class="space-y-1">
                                            <label class="text-xs font-bold text-slate-200">Thư mục lưu trữ video download (YouTube / Direct):</label>
                                            <div class="flex gap-2">
                                                <input id="tfSetDlDir" autocomplete="off" spellcheck="false" placeholder="E:\\Download" class="flex-1 rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white font-mono" />
                                                <button type="button" id="tfSetDlPick" class="tf-btn bg-sky-700">Chọn…</button>
                                                <button type="button" id="tfSetDlOpen" class="tf-btn bg-slate-700">📂 Mở</button>
                                            </div>
                                        </div>
                                        <div class="space-y-1">
                                            <label class="text-xs font-bold text-slate-200">Thư mục chứa video render:</label>
                                            <div class="flex gap-2">
                                                <input id="tfSetRenderDir" autocomplete="off" spellcheck="false" placeholder="E:\\Done Capcut\\Tiktok" class="flex-1 rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white font-mono" />
                                                <button type="button" id="tfSetRenderPick" class="tf-btn bg-sky-700">Chọn…</button>
                                                <button type="button" id="tfSetRenderOpen" class="tf-btn bg-slate-700">📂 Mở</button>
                                            </div>
                                        </div>
                                        <div class="pt-2 border-t border-slate-800 space-y-2">
                                            <div class="text-xs font-extrabold text-cyan-300">🎬 Chế độ độ phân giải tải video (Phân chia 2 kiểu):</div>
                                            <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                                <div class="rounded-lg bg-slate-950/90 border border-sky-500/35 p-3 space-y-1">
                                                    <div class="flex items-center justify-between gap-2">
                                                        <span class="text-xs font-bold text-white">1. Video tải thường (Thủ công / Direct)</span>
                                                        <span class="px-2 py-0.5 rounded bg-sky-950 border border-sky-400/50 text-sky-300 font-extrabold text-[10px]">Cố định 1080p (Full HD)</span>
                                                    </div>
                                                    <p class="text-[11px] text-slate-400">Độ phân giải chuẩn 1080p sắc nét dành cho video tải vào máy để biên tập hoặc render.</p>
                                                </div>
                                                <div class="rounded-lg bg-slate-950/90 border border-emerald-500/35 p-3 space-y-1">
                                                    <div class="flex items-center justify-between gap-2">
                                                        <span class="text-xs font-bold text-white">2. Video theo dõi &amp; Auto Upload</span>
                                                        <span class="px-2 py-0.5 rounded bg-emerald-950 border border-emerald-400/50 text-emerald-300 font-extrabold text-[10px]">Cố định 720p (HD)</span>
                                                    </div>
                                                    <p class="text-[11px] text-slate-400">Chuẩn nén 720p tối ưu dung lượng và tốc độ xử lý khi theo dõi kênh tự động đăng TikTok.</p>
                                                </div>
                                            </div>
                                        </div>
                                        <div class="pt-2 border-t border-slate-800 space-y-2">
                                            <label class="text-xs font-bold text-slate-200 block">YouTube API Keys (mỗi dòng 1 key, hiển thị 10 dòng):</label>
                                            <textarea id="tfSetYtKeys" rows="10" placeholder="AIzaSy..." class="w-full rounded-lg bg-slate-950 border border-slate-700 p-2.5 text-xs text-white font-mono leading-relaxed min-h-[210px]"></textarea>
                                        </div>
                                        <div class="space-y-1.5">
                                            <label class="text-xs font-bold text-slate-200 block">Telegram nhận thông báo (Bot Token &amp; Chat ID):</label>
                                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                <input id="tfSetTgToken" ${managedSecretInputAttrs} placeholder="Bot Token..." class="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white" />
                                                <input id="tfSetTgChat" placeholder="Chat ID..." class="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white" />
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                <!-- SUB-TAB 2: 🌐 Proxy / Tải -->
                                <div id="tfSetPanel_proxy" class="hidden space-y-4">
                                    <div>
                                        <h3 class="text-base font-extrabold text-white">🌐 Proxy &amp; Tải</h3>
                                        <p class="text-xs text-slate-400">Định tuyến trích/tải qua proxy của profile, danh sách host bypass khi upload và proxy xoay tua YouTube.</p>
                                    </div>
                                    <div class="rounded-xl bg-[#131424] border border-slate-700/80 p-4 space-y-4">
                                        <label class="flex items-center gap-2 text-sm font-bold text-sky-400 cursor-pointer">
                                            <input type="checkbox" id="tfSetDlProfileProxy" class="accent-blue-500 w-4 h-4" />
                                            <span>Trích + tải qua proxy của profile</span>
                                        </label>
                                        <div class="space-y-1.5">
                                            <label class="text-xs font-bold text-slate-200 block">Host bypass proxy khi upload</label>
                                            <textarea id="tfSetBypassHosts" rows="2" placeholder="*.tiktokcdn.com;*.byteoversea.com;*.ibytedtos.com;*.tiktokv.com;tiktokcdn.com" class="w-full rounded-lg bg-slate-950 border border-slate-700 p-2.5 text-xs text-white font-mono"></textarea>
                                        </div>
                                        <div class="pt-2 border-t border-slate-800 space-y-3">
                                            <label class="flex items-center gap-2 text-sm font-bold text-cyan-400 cursor-pointer">
                                                <input type="checkbox" id="tfSetYtProxyEnabled" class="accent-cyan-500 w-4 h-4" />
                                                <span>Bật proxy xoay tua — trích link YouTube</span>
                                            </label>
                                            <div class="flex flex-wrap items-center gap-2">
                                                <label class="flex items-center gap-1.5 text-xs text-slate-300">
                                                    <span>Tài khoản PIA:</span>
                                                    <input id="tfSetPiaUser" placeholder="p8XXXXXX" class="w-36 rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white" />
                                                </label>
                                                <label class="flex items-center gap-1.5 text-xs text-slate-300">
                                                    <span>Mật khẩu:</span>
                                                    <input id="tfSetPiaPass" ${managedSecretInputAttrs} placeholder="••••••••" class="w-36 rounded bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white" />
                                                </label>
                                                <select id="tfSetPiaCount" class="rounded bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-white">
                                                    <option value="2">2 cổng</option>
                                                    <option value="4" selected>4 cổng</option>
                                                    <option value="6">6 cổng</option>
                                                </select>
                                                <button type="button" id="tfSetPiaFetchBtn" class="tf-btn" style="background:linear-gradient(135deg,#059669,#0ea5e9);">⚡ Lấy SOCKS5 Nhanh</button>
                                                <button type="button" id="tfSetTestProxiesBtn" class="tf-btn bg-indigo-700">🔌 Test tất cả</button>
                                                <span id="tfSetProxyStats" class="text-xs font-bold text-slate-300">0 hợp lệ</span>
                                            </div>
                                            <textarea id="tfSetYtProxyList" rows="5" placeholder="Dán danh sách proxy tại đây (hỗ trợ HTTP và SOCKS5, mỗi dòng 1 proxy)..." class="w-full rounded-lg bg-slate-950 border border-slate-700 p-2.5 text-xs text-white font-mono"></textarea>
                                        </div>
                                    </div>
                                </div>

                                <!-- SUB-TAB 3: 💾 Backup tự động -->
                                <div id="tfSetPanel_backup" class="hidden space-y-4">
                                    <div>
                                        <h3 class="text-base font-extrabold text-white">💾 Backup tự động</h3>
                                        <p class="text-xs text-slate-400">Nén toàn bộ cấu hình, tài khoản, proxy, thống kê &amp; preset thành 1 file zip theo lịch hẹn mỗi ngày.</p>
                                    </div>
                                    <div class="rounded-xl bg-[#131424] border border-slate-700/80 p-4 space-y-4">
                                        <label class="flex items-center gap-2 text-sm font-bold text-cyan-400 cursor-pointer">
                                            <input type="checkbox" id="tfSetBackupEnabled" class="accent-cyan-500 w-4 h-4" />
                                            <span>Bật tự động backup mỗi ngày</span>
                                        </label>
                                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                                            <label class="space-y-1"><span class="text-slate-300 font-bold">Giờ backup (giờ máy):</span><input id="tfSetBackupTime" placeholder="03:00" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white" /></label>
                                            <label class="space-y-1"><span class="text-slate-300 font-bold">Giữ lại (ngày) — 0 = giữ tất cả:</span><input id="tfSetBackupKeep" type="number" min="0" max="365" value="7" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white" /></label>
                                        </div>
                                        <div class="space-y-1">
                                            <label class="text-xs font-bold text-slate-300">Thư mục lưu backup:</label>
                                            <div class="flex gap-2">
                                                <input id="tfSetBackupDir" autocomplete="off" spellcheck="false" placeholder="Mặc định: %LOCALAPPDATA%\\TikFlowWebAgent\\backups" class="flex-1 rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white font-mono" />
                                                <button type="button" id="tfSetBackupPick" class="tf-btn bg-sky-700">Chọn…</button>
                                            </div>
                                        </div>
                                        <div class="flex flex-wrap items-center gap-3 pt-1">
                                            <button type="button" id="tfSetBackupNowBtn" class="tf-btn px-4 py-2" style="background:linear-gradient(135deg,#0ea5e9,#2563eb);">💾 Backup ngay</button>
                                            <span id="tfSetBackupStatus" class="text-xs text-cyan-300 font-semibold"></span>
                                        </div>
                                    </div>
                                </div>

                                <!-- SUB-TAB 4: 🔄 Cập nhật -->
                                <div id="tfSetPanel_update" class="hidden space-y-4">
                                    <div>
                                        <h3 class="text-base font-extrabold text-white">🔄 Cập nhật &amp; Thành phần máy</h3>
                                        <p class="text-xs text-slate-400">Kiểm tra cập nhật ứng dụng TikFlow Uploader, nhân trình duyệt Anti-detect và các thành phần chạy nền.</p>
                                    </div>
                                    <div class="rounded-xl bg-[#131424] border border-slate-700/80 p-4 flex flex-wrap items-center justify-between gap-3">
                                        <div>
                                            <div class="font-extrabold text-sm text-white">Cập nhật TikFlow Uploader <span class="ml-1.5 px-2 py-0.5 rounded bg-indigo-950 border border-indigo-500/50 text-indigo-200 text-[11px]">v1.0.0</span></div>
                                            <div id="tfSetAppUpdStatus" class="text-xs text-emerald-400 mt-1">✅ Đang dùng phiên bản mới nhất</div>
                                        </div>
                                        <button type="button" id="tfSetCheckAppUpd" class="tf-btn bg-blue-600">Kiểm tra</button>
                                    </div>
                                    <div class="rounded-xl bg-[#131424] border border-slate-700/80 p-4 space-y-2.5">
                                        <div class="flex flex-wrap items-center justify-between gap-2">
                                            <div class="font-extrabold text-sm text-white">🌐 Fingerprint Chromium</div>
                                            <span id="tfSetFpBadge" class="px-2.5 py-0.5 rounded bg-cyan-950 border border-cyan-500/50 text-cyan-300 text-xs font-bold" aria-live="polite"></span>
                                        </div>
                                        <div class="flex flex-wrap items-center gap-2 pt-1">
                                            <button type="button" id="tfSetCheckFpBtn" class="tf-btn bg-sky-700">🔍 Kiểm tra bản nhân mới</button>
                                            <button type="button" id="tfSetUpdateFpBtn" class="tf-btn bg-emerald-700">🚀 Cập nhật ngay</button>
                                        </div>
                                    </div>
                                    <div class="rounded-xl bg-[#131424] border border-slate-700/80 p-4 space-y-3">
                                        <div class="flex flex-wrap items-center justify-between gap-2">
                                            <div class="font-extrabold text-sm text-cyan-300">🖥️ Thành phần máy &amp; Bộ chạy nền</div>
                                            <label class="flex items-center gap-1.5 text-xs text-slate-200 cursor-pointer">
                                                <input type="checkbox" id="tfSetAutostart" class="accent-cyan-500" />
                                                <span>Tự chạy cùng Windows</span>
                                            </label>
                                        </div>
                                        <div id="tfSetComponents" class="grid grid-cols-1 sm:grid-cols-2 gap-2"></div>
                                        <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800 text-[11px] text-slate-400">
                                            <span>Trên máy chủ tự động chạy sẵn. Chỉ tải .bat khi dùng trên máy khách khác:</span>
                                            <button type="button" id="tfSetDownloadBat" class="tf-btn bg-emerald-700">⬇ Tải .bat cho máy khách</button>
                                        </div>
                                    </div>
                                </div>

                                <!-- SUB-TAB 5: 🛠️ Bảo trì -->
                                <div id="tfSetPanel_maintenance" class="hidden space-y-4">
                                    <div>
                                        <h3 class="text-base font-extrabold text-white">🛠️ Bảo trì hệ thống</h3>
                                        <p class="text-xs text-slate-400">Dọn dẹp bộ nhớ đệm, file nháp tạm thời và quản lý nhật ký hoạt động.</p>
                                    </div>
                                    <div class="rounded-xl bg-[#131424] border border-slate-700/80 p-4 flex flex-wrap items-center justify-between gap-3">
                                        <div>
                                            <div class="font-extrabold text-sm text-white">🧹 Dọn dẹp Cache Profiles (An toàn tuyệt đối)</div>
                                            <div class="text-xs text-slate-400 mt-0.5">Xóa Cache, Code Cache, GPUCache của trình duyệt — KHÔNG ảnh hưởng Cookie hay đăng nhập TikTok.</div>
                                        </div>
                                        <button type="button" id="tfMaintCleanCache" class="tf-btn bg-amber-600">Dọn Cache Profile</button>
                                    </div>
                                    <div class="rounded-xl bg-[#131424] border border-slate-700/80 p-4 flex flex-wrap items-center justify-between gap-3">
                                        <div>
                                            <div class="font-extrabold text-sm text-white">🗑️ Dọn dẹp File nháp tạm thời (Runtime Temp)</div>
                                            <div class="text-xs text-slate-400 mt-0.5">Xóa các video test, frame png debug, file download dở dang trong thư mục tạm cũ hơn 24 giờ.</div>
                                        </div>
                                        <button type="button" id="tfMaintCleanTemp" class="tf-btn bg-rose-700">Dọn Thư Mục Tạm</button>
                                    </div>
                                    <div class="rounded-xl bg-[#131424] border border-slate-700/80 p-4 flex flex-wrap items-center justify-between gap-3">
                                        <div>
                                            <div class="font-extrabold text-sm text-white">📂 Nhật ký hoạt động (Logs)</div>
                                            <div class="text-xs text-slate-400 mt-0.5">Mở thư mục chứa log chi tiết các tiến trình upload, tải video và lỗi hệ thống trên máy chủ.</div>
                                        </div>
                                        <button type="button" id="tfMaintOpenLogs" class="tf-btn bg-sky-700">Mở thư mục Logs</button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- BOTTOM FOOTER BAR (clean, without customer info row) -->
                <div class="bg-[#0e1020] border-t border-[#282d52] px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div id="tfFooterLeft" class="text-slate-300 truncate max-w-[70%]">PIA: 0/0 phiên đang dùng có SOCKS5 riêng - user chưa chạy không mở kết nối.</div>
                    <div class="px-2.5 py-0.5 rounded-md bg-indigo-950/90 border border-indigo-500/50 text-indigo-200 font-bold text-[10px]">
                        Giới hạn riêng: 1-100 video/ngày/kênh
                    </div>
                </div>
            </div>

            <!-- EXACT 12-ITEM "⚙️ Tiện ích ▼" POPUP MENU (moved to document.body for exact viewport coords!) -->
            <div id="tfUtilitiesMenu" class="hidden fixed z-[160] tf-util-menu p-1.5 space-y-0.5">
                <button type="button" data-tf-util="traffic" class="tf-util-item">📊 Nguồn Traffic</button>
                <button type="button" data-tf-util="payout_threshold" class="tf-util-item">💵 Đặt Payout tối thiểu</button>
                <button type="button" data-tf-util="transactions" class="tf-util-item">💳 Lịch sử GD &amp; Payout</button>
                <button type="button" data-tf-util="kyc_link" class="tf-util-item">🪪 Link KYC (Xác minh)</button>
                <button type="button" data-tf-util="vpcs2" class="tf-util-item">🛡️ VPCS 2 · ĐK thưởng</button>
                <button type="button" data-tf-util="appeal" class="tf-util-item">🔍 Xem / Kháng vi phạm</button>
                <div class="h-px bg-slate-400/30 my-1"></div>
                <button type="button" data-tf-util="apply_crp" class="tf-util-item">🚀 Gửi duyệt BKT</button>
                <button type="button" data-tf-util="opt_out_crp" class="tf-util-item">🚪 Thoát quỹ BKT</button>
                <div class="h-px bg-slate-400/30 my-1"></div>
                <button type="button" data-tf-check-util="kyc" class="tf-util-item">🛡️ Check KYC &amp; PTTT</button>
                <button type="button" data-tf-check-util="passport" class="tf-util-item">🛂 Check TT Passport</button>
                <div class="h-px bg-slate-400/30 my-1"></div>
                <button type="button" data-tf-util-nav="check_dup" class="tf-util-item">🔁 Check trùng kênh</button>
                <button type="button" data-tf-util-nav="auto_dedup" class="tf-util-item">🛡️ Tự động quản lý</button>
            </div>

            <!-- MODAL: THÊM KÊNH MỚI + THÊM HÀNG LOẠT (1:1 DESKTOP APP) -->
            <div id="tfModalAccount" class="hidden fixed inset-0 z-[125] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4" onclick="if(event.target===this)this.classList.add('hidden')">
                <div class="w-full max-w-2xl rounded-2xl border border-indigo-500/50 text-xs text-slate-200 shadow-2xl overflow-hidden" style="background:linear-gradient(155deg,#1d1452 0%,#151b45 55%,#122845 100%);">
                    <div class="px-5 pt-4 pb-2 flex items-center justify-between border-b border-white/10">
                        <div class="flex items-center gap-2">
                            <button type="button" id="tfAccTabSingle" class="px-3.5 py-1.5 rounded-xl font-extrabold text-xs bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow">➕ Thêm 1 kênh</button>
                            <button type="button" id="tfAccTabBulk" class="px-3.5 py-1.5 rounded-xl font-bold text-xs bg-white/10 hover:bg-white/15 text-slate-200">📋 Thêm hàng loạt</button>
                        </div>
                        <button type="button" onclick="document.getElementById('tfModalAccount').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-white/10 hover:bg-rose-600 text-white font-bold">×</button>
                    </div>

                    <!-- TAB 1: THÊM KÊNH MỚI (1:1 SCREENSHOT 11) -->
                    <form id="tfAccountForm" autocomplete="off" class="p-5 space-y-3.5">
                        <input type="hidden" id="tfAccId" />
                        <div>
                            <div class="text-[11px] font-bold text-sky-300">Cấu hình kênh</div>
                            <h3 id="tfAccModalTitle" class="text-xl font-black text-amber-300 leading-tight">Thêm kênh mới</h3>
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <label class="space-y-1">
                                <span class="text-sky-300 font-semibold">Email TikTok *</span>
                                <input id="tfAccEmail" inputmode="email" autocomplete="off" placeholder="name@example.com" class="w-full rounded-xl bg-[#272048]/85 border border-amber-300/60 focus:border-amber-300 px-3.5 py-2.5 text-white outline-none" />
                            </label>
                            <div class="space-y-1">
                                <label for="tfAccPass" class="block text-sky-300 font-semibold">Mật khẩu TikTok</label>
                                <button type="button" id="tfAccEditPass" class="hidden w-full rounded-xl bg-[#272048]/85 border border-amber-300/60 hover:border-amber-300 px-3.5 py-2.5 text-left text-slate-200">Đổi mật khẩu đã lưu trong tool</button>
                                <input id="tfAccPass" ${managedSecretInputAttrs} placeholder="••••••••" class="w-full rounded-xl bg-[#272048]/85 border border-amber-300/60 focus:border-amber-300 px-3.5 py-2.5 text-white outline-none" />
                            </div>
                            <div class="space-y-1">
                                <span class="text-sky-300 font-semibold block">Nhóm kênh</span>
                                <input type="hidden" id="tfAccGroup" value="" />
                                <button type="button" id="tfAccGroupBtn" class="w-full rounded-xl bg-[#1a2b4d] hover:bg-[#223863] border border-amber-300/50 px-3 py-2.5 text-white font-semibold flex items-center justify-between gap-2 transition cursor-pointer">
                                    <span id="tfAccGroupDisp" class="inline-flex items-center gap-2 min-w-0 truncate"></span>
                                    <i class="fa-solid fa-chevron-down text-[10px] text-sky-300 shrink-0"></i>
                                </button>
                            </div>
                            <div class="space-y-1">
                                <span class="text-sky-300 font-semibold block">Server PIA/SOCKS5 riêng *</span>
                                <input type="hidden" id="tfAccRegion" value="us-new-york" />
                                <button type="button" id="tfAccRegionBtn" class="w-full rounded-xl bg-[#1a2b4d] hover:bg-[#223863] border border-sky-400/50 px-3 py-2.5 text-white font-semibold flex items-center justify-between gap-2 transition cursor-pointer">
                                    <span id="tfAccRegionDisp" class="inline-flex items-center gap-2 min-w-0 truncate"></span>
                                    <i class="fa-solid fa-chevron-down text-[10px] text-sky-300 shrink-0"></i>
                                </button>
                            </div>
                            <div class="space-y-1">
                                <span class="text-sky-300 font-semibold block">Proxy riêng (SOCKS5 / HTTP)</span>
                                <input type="hidden" id="tfAccProxySelect" value="" />
                                <button type="button" id="tfAccProxyBtn" class="w-full rounded-xl bg-[#1a2b4d] hover:bg-[#223863] border border-sky-400/40 px-3 py-2.5 text-white font-semibold flex items-center justify-between gap-2 transition cursor-pointer">
                                    <span id="tfAccProxyDisp" class="inline-flex items-center gap-2 min-w-0 truncate"></span>
                                    <i class="fa-solid fa-chevron-down text-[10px] text-sky-300 shrink-0"></i>
                                </button>
                            </div>
                            <div class="space-y-1">
                                <span class="text-sky-300 font-semibold block">Folder video riêng</span>
                                <div class="flex gap-2">
                                    <input id="tfAccFolder" autocomplete="off" spellcheck="false" placeholder="E:\\TikTok\\username hoặc đường dẫn folder ..." class="flex-1 min-w-0 rounded-xl bg-[#272048]/85 border border-amber-300/50 px-3 py-2.5 text-white font-mono text-[11px] outline-none" />
                                    <button type="button" id="tfAccPickNative" class="px-4 py-2 rounded-xl bg-gradient-to-b from-sky-400 to-blue-600 hover:brightness-110 text-white font-semibold shrink-0">Chọn</button>
                                </div>
                            </div>
                        </div>

                        <div class="space-y-1">
                            <span class="text-sky-300 font-semibold block">OAuth2 Token đọc code mail <span class="text-slate-400 font-normal">(tùy chọn: refresh_token::client_id hoặc refresh_token|client_id)</span></span>
                            <input id="tfAccOAuth" placeholder="M.C5xx_...::9e5f94bc-e8a4-4e73-b8be-63364c29d753 (để trống nếu giữ nguyên)" class="w-full rounded-xl bg-[#272048]/85 border border-sky-400/45 px-3 py-2 text-white font-mono text-[11px] outline-none" />
                            <span id="tfAccOAuthSaved" class="hidden text-[11px] text-emerald-300">Đã lưu OAuth2. Để trống nếu giữ token hiện tại.</span>
                        </div>

                        <!-- Extra fields shown when editing an existing channel -->
                        <div id="tfAccEditExtras" class="hidden grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                            <label class="space-y-1"><span class="text-sky-300">Username (@)</span><input id="tfAccUser" placeholder="@username" class="w-full rounded-xl bg-[#1a2146] border border-slate-600 px-3 py-2 text-white" /></label>
                            <label class="space-y-1"><span class="text-sky-300">Tên hiển thị</span><input id="tfAccDisplay" class="w-full rounded-xl bg-[#1a2146] border border-slate-600 px-3 py-2 text-white" /></label>
                            <label class="space-y-1"><span class="text-sky-300">Giới hạn / ngày</span><input id="tfAccLimit" type="number" min="1" max="100" value="3" class="w-full rounded-xl bg-[#1a2146] border border-slate-600 px-3 py-2 text-white" /></label>
                        </div>

                        <!-- Chế độ tiêu đề -->
                        <div class="space-y-1.5">
                            <span class="text-sky-300 font-semibold block">Chế độ tiêu đề</span>
                            <input type="hidden" id="tfAccTitleMode" value="smart" />
                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                <button type="button" data-tf-tmode="smart" class="tf-tmode-card text-left p-3 rounded-xl border border-indigo-400/35 bg-[#202658]/70 hover:bg-[#272f6a] transition">
                                    <div class="flex items-start gap-2">
                                        <span class="tf-tmode-dot mt-0.5 w-4 h-4 rounded-full border-2 border-slate-400 bg-slate-200 shrink-0"></span>
                                        <div>
                                            <div class="font-extrabold text-white text-xs">Smart tiêu đề</div>
                                            <div class="text-[10.5px] text-slate-300 mt-0.5 leading-snug">Ưu tiên hashtag từ TXT, rồi tên file. Tên chỉ có số part thì để trống.</div>
                                        </div>
                                    </div>
                                </button>
                                <button type="button" data-tf-tmode="none" class="tf-tmode-card text-left p-3 rounded-xl border-2 border-emerald-400/70 bg-emerald-900/45 transition">
                                    <div class="flex items-start gap-2">
                                        <span class="tf-tmode-dot mt-0.5 w-4 h-4 rounded-full border-4 border-sky-400 bg-white shrink-0"></span>
                                        <div>
                                            <div class="font-extrabold text-white text-xs">Không tiêu đề</div>
                                            <div class="text-[10.5px] text-slate-300 mt-0.5 leading-snug">Xóa sạch ô caption trước khi đăng.</div>
                                        </div>
                                    </div>
                                </button>
                                <button type="button" data-tf-tmode="txt" class="tf-tmode-card text-left p-3 rounded-xl border border-indigo-400/35 bg-[#202658]/70 hover:bg-[#272f6a] transition">
                                    <div class="flex items-start gap-2">
                                        <span class="tf-tmode-dot mt-0.5 w-4 h-4 rounded-full border-2 border-slate-400 bg-slate-200 shrink-0"></span>
                                        <div>
                                            <div class="font-extrabold text-white text-xs">Lấy từ TXT</div>
                                            <div class="text-[10.5px] text-slate-300 mt-0.5 leading-snug">Thiếu hoặc rỗng TXT sẽ fallback về không tiêu đề.</div>
                                        </div>
                                    </div>
                                </button>
                                <button type="button" data-tf-tmode="file" class="tf-tmode-card text-left p-3 rounded-xl border border-indigo-400/35 bg-[#202658]/70 hover:bg-[#272f6a] transition">
                                    <div class="flex items-start gap-2">
                                        <span class="tf-tmode-dot mt-0.5 w-4 h-4 rounded-full border-2 border-slate-400 bg-slate-200 shrink-0"></span>
                                        <div>
                                            <div class="font-extrabold text-white text-xs">Lấy tiêu đề từ file</div>
                                            <div class="text-[10.5px] text-slate-300 mt-0.5 leading-snug">Bỏ [tên kênh], (ID video) và đuôi file. Giữ hashtag trong tên.</div>
                                        </div>
                                    </div>
                                </button>
                            </div>
                        </div>

                        <div class="rounded-xl border border-sky-400/40 bg-[#153152]/75 px-3.5 py-2.5 flex items-center gap-3">
                            <span class="px-2 py-1 rounded-md bg-sky-500/20 border border-sky-400/50 text-sky-300 font-black text-[11px]">ID</span>
                            <div>
                                <div class="font-extrabold text-white text-xs">Tự nhận diện tài khoản TikTok</div>
                                <div class="text-[11px] text-slate-300">Tool sẽ tự lấy user TikTok từ phiên đăng nhập khi mở trang upload.</div>
                            </div>
                        </div>

                        <div class="flex justify-end gap-2.5 pt-1">
                            <button type="button" onclick="document.getElementById('tfModalAccount').classList.add('hidden')" class="px-5 py-2 rounded-xl bg-indigo-500/80 hover:bg-indigo-500 text-white font-extrabold text-xs">Hủy</button>
                            <button type="submit" id="tfAccSubmitBtn" class="px-6 py-2 rounded-xl text-white font-extrabold text-xs shadow-lg" style="background:linear-gradient(135deg,#ff4d6d,#ff8c24);">Thêm kênh</button>
                        </div>
                    </form>

                    <!-- TAB 2: THÊM TÀI KHOẢN HÀNG LOẠT (1:1 SCREENSHOT 12) -->
                    <form id="tfBulkImportForm" class="hidden p-5 space-y-3">
                        <div>
                            <div class="text-[10.5px] font-extrabold text-amber-400 uppercase tracking-wider">NHẬP KÊNH HÀNG LOẠT</div>
                            <h3 class="text-xl font-black text-white leading-tight">Dán danh sách tài khoản</h3>
                        </div>
                        <div class="text-[11px] text-slate-200 leading-relaxed space-y-0.5">
                            <div>TikFlow tự nhận các định dạng:</div>
                            <div class="font-mono text-slate-300">user TikTok | pass TikTok | email | pass mail | mail khôi phục (tùy chọn)</div>
                            <div>1) idTiktok | password | auth2fa | cookie</div>
                            <div>2) user TikTok | pass TikTok | email | pass mail | khóa 2FA TikTok</div>
                            <div>3) user TikTok | pass TikTok | email | pass mail | refresh token OAuth2 (Client ID mặc định)</div>
                            <div class="pl-3 text-slate-300">Có thể tách OAuth2 thành refresh token | client ID | email khôi phục | dữ liệu phụ</div>
                            <div>4) user TikTok | pass TikTok | email | pass mail | cookie TikTok</div>
                            <div class="text-slate-300">Mật khẩu, khóa 2FA, OAuth2 và cookie được mã hóa theo tài khoản Windows hiện tại.</div>
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div class="space-y-1">
                                <span class="text-sky-300 font-semibold block">Nhóm kênh</span>
                                <input type="hidden" id="tfBulkGroup" value="" />
                                <button type="button" id="tfBulkGroupBtn" class="w-full rounded-xl bg-[#1a2b4d] hover:bg-[#223863] border border-sky-400/50 px-3 py-2 text-white font-semibold flex items-center justify-between gap-2 transition cursor-pointer">
                                    <span id="tfBulkGroupDisp" class="inline-flex items-center gap-2 min-w-0 truncate"></span>
                                    <i class="fa-solid fa-chevron-down text-[10px] text-sky-300 shrink-0"></i>
                                </button>
                            </div>
                            <div class="space-y-1">
                                <span class="text-sky-300 font-semibold block">Server PIA</span>
                                <input type="hidden" id="tfBulkRegion" value="us-new-york" />
                                <button type="button" id="tfBulkRegionBtn" class="w-full rounded-xl bg-[#1a2b4d] hover:bg-[#223863] border border-sky-400/50 px-3 py-2 text-white font-semibold flex items-center justify-between gap-2 transition cursor-pointer">
                                    <span id="tfBulkRegionDisp" class="inline-flex items-center gap-2 min-w-0 truncate"></span>
                                    <i class="fa-solid fa-chevron-down text-[10px] text-sky-300 shrink-0"></i>
                                </button>
                            </div>
                        </div>
                        <div class="space-y-1">
                            <span class="text-sky-300 font-semibold block">Proxy</span>
                            <input type="hidden" id="tfBulkProxy" value="" />
                            <button type="button" id="tfBulkProxyBtn" class="w-full rounded-xl bg-[#1a2b4d] hover:bg-[#223863] border border-sky-400/40 px-3 py-2 text-white font-semibold flex items-center justify-between gap-2 transition cursor-pointer">
                                <span id="tfBulkProxyDisp" class="inline-flex items-center gap-2 min-w-0 truncate"></span>
                                <i class="fa-solid fa-chevron-down text-[10px] text-sky-300 shrink-0"></i>
                            </button>
                        </div>
                        <div class="space-y-1">
                            <span class="text-amber-300 font-bold block">Danh sách tài khoản</span>
                            <textarea id="tfBulkTextarea" autocomplete="off" spellcheck="false" rows="8" placeholder="idTiktok|password|auth2fa|cookie&#10;user01|passTikTok01|mail01@outlook.com|passMail01|BASE32_2FA&#10;user02|passTikTok02|mail02@outlook.com|passMail02|REFRESH_TOKEN::CLIENT_ID&#10;user03|passTikTok03|mail03@outlook.com|passMail03|sessionid=...; sid_tt=..." class="w-full rounded-xl bg-[#142347] border border-amber-400/60 p-3 font-mono text-[11px] text-white placeholder-slate-400 outline-none"></textarea>
                        </div>
                        <div class="flex items-center justify-between pt-1">
                            <span id="tfBulkValidCount" class="text-emerald-300 font-bold">0 tài khoản hợp lệ</span>
                            <div class="flex items-center gap-2.5">
                                <button type="button" onclick="document.getElementById('tfModalAccount').classList.add('hidden')" class="px-5 py-2 rounded-xl bg-indigo-500/80 hover:bg-indigo-500 text-white font-extrabold text-xs">Hủy</button>
                                <button type="submit" class="px-5 py-2 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 hover:brightness-110 text-white font-extrabold text-xs flex items-center gap-1.5"><i class="fa-solid fa-user-plus"></i><span>Thêm vào bảng</span></button>
                            </div>
                        </div>
                    </form>
                </div>
            </div>

            <!-- MODAL: QUẢN LÝ NHÓM KÊNH (1:1 DESKTOP APP — SCREENSHOT 7) -->
            <div id="tfModalGroups" class="hidden fixed inset-0 z-[120] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4" onclick="if(event.target===this)this.classList.add('hidden')">
                <div class="w-full max-w-[560px] rounded-2xl border border-indigo-400/50 p-5 space-y-3.5 text-xs text-slate-100 shadow-2xl" style="background:linear-gradient(155deg,#1d1452 0%,#1d1d59 55%,#1f235f 100%);">
                    <div class="flex items-start justify-between gap-2">
                        <div>
                            <div class="text-[11px] font-extrabold text-sky-400 tracking-wider uppercase">PHÂN NHÓM TÀI KHOẢN</div>
                            <h3 class="text-2xl font-black text-amber-300 leading-tight mt-0.5">Quản lý nhóm kênh</h3>
                            <p class="text-[11.5px] text-slate-200/90 mt-1">Xóa nhóm sẽ xóa cả các kênh trong nhóm. Thêm/Sửa và đổi thứ tự cần bấm Lưu thay đổi.</p>
                        </div>
                        <button type="button" onclick="document.getElementById('tfModalGroups').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-white/10 hover:bg-rose-600 text-white font-bold shrink-0">×</button>
                    </div>
                    <div class="rounded-xl border border-sky-400/55 overflow-hidden bg-[#1b397a]">
                        <div class="max-h-[340px] overflow-y-auto custom-scrollbar">
                            <table class="w-full border-collapse text-xs">
                                <thead class="sticky top-0 z-10 text-amber-200 font-extrabold text-[12px]" style="background:linear-gradient(90deg,#482b7c 0%,#3a4887 40%,#573587 100%);">
                                    <tr>
                                        <th class="py-2.5 px-3 text-center border-b border-r border-sky-300/40 w-[44%]">Nhóm</th>
                                        <th class="py-2.5 px-2 text-center border-b border-r border-sky-300/40 w-[16%]">Số kênh</th>
                                        <th class="py-2.5 px-3 text-center border-b border-sky-300/40 w-[40%]">PIA mặc định</th>
                                    </tr>
                                </thead>
                                <tbody id="tfGroupsModalTbody"></tbody>
                            </table>
                        </div>
                    </div>
                    <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            <button type="button" id="tfGrpAddBtn" class="px-3 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 border border-teal-300/60 text-white font-extrabold text-xs flex items-center gap-1 shadow"><span class="text-purple-200 font-black">+</span> Thêm</button>
                            <button type="button" id="tfGrpEditBtn" class="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 border border-sky-300/60 text-white font-extrabold text-xs flex items-center gap-1 shadow"><span>✏️</span> Sửa</button>
                            <button type="button" id="tfGrpDelBtn" class="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 border border-rose-300/60 text-white font-extrabold text-xs flex items-center gap-1 shadow"><span>🗑</span> Xóa</button>
                            <button type="button" id="tfGrpUpBtn" title="Di chuyển lên" class="w-9 h-9 rounded-xl bg-indigo-500 hover:bg-indigo-400 border border-indigo-300/60 text-white font-black text-sm flex items-center justify-center shadow">⬆</button>
                            <button type="button" id="tfGrpDownBtn" title="Di chuyển xuống" class="w-9 h-9 rounded-xl bg-indigo-500 hover:bg-indigo-400 border border-indigo-300/60 text-white font-black text-sm flex items-center justify-center shadow">⬇</button>
                        </div>
                        <div class="flex items-center gap-1.5">
                            <button type="button" id="tfGrpSaveOrderBtn" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 border border-emerald-300/60 text-white font-extrabold text-xs flex items-center gap-1.5 shadow"><span>✅</span> Lưu thay đổi</button>
                            <button type="button" onclick="document.getElementById('tfModalGroups').classList.add('hidden')" class="px-3.5 py-2 rounded-xl bg-indigo-600/80 hover:bg-indigo-500 border border-indigo-300/50 text-white font-extrabold text-xs flex items-center gap-1 shadow"><span>✖</span> Hủy</button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- MODAL: QUẢN LÝ PROXY (1:1 DESKTOP APP — SCREENSHOT 11) -->
            <div id="tfModalProxy" class="hidden fixed inset-0 z-[120] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4" onclick="if(event.target===this)this.classList.add('hidden')">
                <div class="w-full max-w-[980px] rounded-2xl border border-slate-600/70 bg-[#1a2236] p-5 space-y-3.5 text-xs text-slate-200 shadow-2xl">
                    <div class="flex items-start justify-between gap-2">
                        <div>
                            <h3 class="text-xl font-black text-amber-300 leading-tight">Quản lý Proxy</h3>
                            <p class="text-xs text-slate-300 mt-1">Thêm hoặc nhập hàng loạt, kiểm tra IP rồi gán một Proxy cho từng kênh.</p>
                        </div>
                        <button type="button" onclick="document.getElementById('tfModalProxy').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-slate-800 hover:bg-rose-600 text-white font-bold">×</button>
                    </div>
                    <!-- 7 Action Buttons Row (1:1 Screenshot 11) -->
                    <div class="flex flex-wrap items-center gap-2">
                        <button type="button" id="tfPxAddOneBtn" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 border border-emerald-300/60 text-white font-extrabold text-xs flex items-center gap-1.5 shadow"><i class="fa-solid fa-circle-plus"></i><span>Thêm</span></button>
                        <button type="button" id="tfPxBulkBtn" class="px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 border border-sky-300/60 text-white font-extrabold text-xs flex items-center gap-1.5 shadow"><i class="fa-solid fa-download"></i><span>Nhập hàng loạt</span></button>
                        <button type="button" id="tfPxEditBtn" class="px-3.5 py-2 rounded-xl bg-slate-700 hover:bg-blue-600 border border-slate-500/60 text-slate-200 font-extrabold text-xs flex items-center gap-1.5 shadow disabled:opacity-45"><i class="fa-solid fa-pen"></i><span>Sửa</span></button>
                        <button type="button" id="tfPxCheckSelBtn" class="px-3.5 py-2 rounded-xl bg-slate-700 hover:bg-teal-600 border border-slate-500/60 text-slate-200 font-extrabold text-xs flex items-center gap-1.5 shadow disabled:opacity-45"><i class="fa-solid fa-circle-check"></i><span>Check đã chọn</span></button>
                        <button type="button" id="tfPxCheckAllBtn" class="px-3.5 py-2 rounded-xl bg-green-600 hover:bg-green-500 border border-green-300/60 text-white font-extrabold text-xs flex items-center gap-1.5 shadow"><i class="fa-solid fa-check-double"></i><span>Check tất cả</span></button>
                        <button type="button" id="tfPxAssignBtn" class="px-3.5 py-2 rounded-xl bg-slate-700 hover:bg-indigo-600 border border-slate-500/60 text-slate-200 font-extrabold text-xs flex items-center gap-1.5 shadow disabled:opacity-45"><i class="fa-solid fa-right-left"></i><span>Gán cho kênh</span></button>
                        <button type="button" id="tfPxDelBtn" class="px-3.5 py-2 rounded-xl bg-slate-700 hover:bg-rose-600 border border-slate-500/60 text-slate-200 font-extrabold text-xs flex items-center gap-1.5 shadow disabled:opacity-45"><i class="fa-solid fa-trash-can"></i><span>Xóa</span></button>
                    </div>
                    <!-- 8-Column Purple-Header Proxy Table -->
                    <div class="rounded-xl border border-slate-600/70 bg-[#232d3b] overflow-hidden">
                        <div class="overflow-x-auto max-h-[380px] min-h-[260px] overflow-y-auto custom-scrollbar">
                            <table class="w-full border-collapse text-xs">
                                <thead class="sticky top-0 z-10 text-amber-200 font-extrabold text-[12px]" style="background:linear-gradient(90deg,#4d387b 0%,#443a77 50%,#4d387b 100%);">
                                    <tr>
                                        <th class="py-2.5 px-3 text-center border-b border-r border-indigo-400/40">Loại</th>
                                        <th class="py-2.5 px-3 text-center border-b border-r border-indigo-400/40">Tài khoản</th>
                                        <th class="py-2.5 px-3 text-center border-b border-r border-indigo-400/40">Mật khẩu</th>
                                        <th class="py-2.5 px-3 text-center border-b border-r border-indigo-400/40">IP</th>
                                        <th class="py-2.5 px-3 text-center border-b border-r border-indigo-400/40">Quốc gia / Vùng</th>
                                        <th class="py-2.5 px-3 text-center border-b border-r border-indigo-400/40">Ping</th>
                                        <th class="py-2.5 px-3 text-center border-b border-r border-indigo-400/40">Trạng thái</th>
                                        <th class="py-2.5 px-3 text-center border-b border-indigo-400/40">Số kênh dùng</th>
                                    </tr>
                                </thead>
                                <tbody id="tfProxyModalTbody" class="divide-y divide-slate-700/70"></tbody>
                            </table>
                        </div>
                    </div>
                    <div class="flex items-center justify-between pt-1">
                        <div id="tfProxyFooterInfo" class="text-xs font-semibold text-slate-300">0 Proxy · 0 kênh đang dùng</div>
                        <button type="button" onclick="document.getElementById('tfModalProxy').classList.add('hidden')" class="px-5 py-2 rounded-xl bg-indigo-600/85 hover:bg-indigo-500 border border-indigo-300/50 text-white font-extrabold text-xs flex items-center gap-1.5 shadow"><i class="fa-solid fa-circle-xmark"></i><span>Đóng</span></button>
                    </div>
                </div>
            </div>

            <!-- MODAL: DUYỆT THƯ MỤC MÁY CHỦ -->
            <div id="tfModalDir" class="hidden fixed inset-0 z-[130] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4" onclick="if(event.target===this)this.classList.add('hidden')">
                <div class="w-full max-w-2xl rounded-2xl border border-indigo-500/60 bg-[#131526] p-4 space-y-3 text-xs text-slate-200 shadow-2xl">
                    <div class="flex items-center justify-between border-b border-slate-700 pb-2">
                        <h3 id="tfDirTitle" class="text-sm font-extrabold text-indigo-300">Duyệt thư mục trên máy chủ</h3>
                        <button type="button" onclick="document.getElementById('tfModalDir').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-slate-800 hover:bg-rose-600 text-white font-bold">×</button>
                    </div>
                    <div class="flex gap-2">
                        <button type="button" id="tfDirUp" class="tf-btn bg-slate-700">⬆ Lên</button>
                        <input id="tfDirPath" class="flex-1 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 font-mono text-white" />
                        <button type="button" id="tfDirGo" class="tf-btn bg-cyan-700">Đi tới</button>
                    </div>
                    <div id="tfDirList" class="h-80 overflow-y-auto custom-scrollbar rounded-xl border border-slate-800 bg-slate-950/80 divide-y divide-slate-800/60"></div>
                    <div class="flex items-center justify-between pt-2 border-t border-slate-800">
                        <span id="tfDirHint" class="text-slate-400"></span>
                        <div class="flex gap-2">
                            <button type="button" onclick="document.getElementById('tfModalDir').classList.add('hidden')" class="tf-btn bg-slate-700">Đóng</button>
                            <button type="button" id="tfDirChoose" class="tf-btn bg-emerald-600">Chọn thư mục này</button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- MODAL: STUDIO CHECK POST (BÊ NGUYÊN 1:1 TỪ CHECK POST CỦA CHECKTIKTOK.SITE) -->
            <div id="tfModalCheckPost" class="hidden fixed inset-0 z-[135] bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4" onclick="if(event.target===this)this.classList.add('hidden')">
                <div id="tfCpDialogBody" class="w-full max-w-[96vw] xl:max-w-[1480px] rounded-2xl border border-slate-700/80 bg-[#0b1021] text-xs text-slate-200 shadow-2xl flex flex-col overflow-hidden">
                    <!-- Header (1:1 index.html L1730-1811) -->
                    <div class="px-4 py-2.5 bg-slate-950/95 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 flex-shrink-0">
                        <div class="flex items-center gap-3 min-w-0">
                            <div class="relative flex-shrink-0">
                                <img id="tfCpAvatarImg" src="https://ui-avatars.com/api/?name=User&background=0ea5e9&color=fff&bold=true" class="w-10 h-10 rounded-xl object-cover border-2 border-cyan-500/50 shadow-md flex-shrink-0" alt="Avatar" referrerpolicy="no-referrer" />
                            </div>
                            <div class="leading-tight min-w-0">
                                <div class="flex items-center gap-2 flex-wrap">
                                    <span id="tfCpDisplay" class="min-w-0 [overflow-wrap:anywhere] font-extrabold text-base text-white leading-tight"></span>
                                    <span id="tfCpFlag" class="inline-block"></span>
                                    <span class="px-1.5 py-0.5 rounded-md bg-cyan-950 text-cyan-400 border border-cyan-800/60 text-[10px] font-black uppercase">STUDIO</span>

                                    <!-- Đổi Nick Dropdown (1:1 index.html L1740-1771) -->
                                    <div class="relative inline-block ml-0.5">
                                        <button type="button" id="tfCpAccDropBtn" class="px-2 py-0.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 hover:text-white transition flex items-center gap-1.5 shadow-sm active:scale-95" title="Chuyển đổi giữa các tài khoản trong nhóm">
                                            <i class="fa-solid fa-users text-cyan-400"></i>
                                            <span id="tfCpNickBadge">0 nick</span>
                                            <i class="fa-solid fa-chevron-down text-[10px] text-slate-400"></i>
                                        </button>
                                        <div id="tfCpAccDropMenu" class="hidden absolute left-0 mt-2 w-80 rounded-2xl p-2.5 z-50 divide-y divide-slate-800/80 shadow-[0_20px_50px_rgba(0,0,0,0.95)] border border-cyan-500/40" style="background-color: #0b1329 !important;">
                                            <div class="text-[11px] font-bold text-slate-400 px-2 pb-1.5 flex items-center justify-between">
                                                <span>CHỌN TÀI KHOẢN STUDIO</span>
                                                <span id="tfCpDropAccCount" class="text-cyan-400 font-mono">0</span>
                                            </div>
                                            <div id="tfCpAccListContainer" class="py-1.5 max-h-[330px] overflow-y-auto custom-scrollbar space-y-1"></div>
                                        </div>
                                    </div>
                                </div>
                                <div class="flex items-center gap-2 text-xs text-slate-400 mt-0.5 flex-wrap">
                                    <span id="tfCpUsername" class="min-w-0 [overflow-wrap:anywhere] text-cyan-400 font-semibold font-mono"></span>
                                    <span class="text-slate-400">•</span>
                                    <span id="tfCpUid" class="font-mono text-xs text-slate-100 font-semibold">UID: -</span>
                                    <span class="text-slate-400">•</span>
                                    <span id="tfCpCreated" class="text-xs text-slate-100 font-semibold">Tạo: -</span>
                                </div>
                            </div>
                        </div>
                        <div class="flex items-center gap-1.5 self-end sm:self-auto flex-wrap">
                            <button type="button" id="tfCpOpenChannelBtn" class="px-3 py-1.5 rounded-lg bg-[#0284c7] hover:bg-[#0369a1] border border-sky-300/50 text-white text-xs font-semibold transition flex items-center gap-1.5 shadow active:scale-95">
                                <i class="fa-solid fa-globe"></i>
                                <span>Mở kênh</span>
                            </button>
                            <button type="button" id="tfCpVpcs2Btn" class="px-3 py-1.5 rounded-lg bg-[#dc2646] hover:bg-[#e11d48] border border-rose-300/50 text-white text-xs font-semibold transition flex items-center gap-1.5 shadow active:scale-95">
                                <i class="fa-solid fa-shield-halved"></i>
                                <span>VPCS 2</span>
                            </button>
                            <button type="button" id="tfCpAppealBtn" class="px-3 py-1.5 rounded-lg bg-[#7c3aed] hover:bg-[#6d28d9] border border-purple-300/50 text-white text-xs font-semibold transition flex items-center gap-1.5 shadow active:scale-95">
                                <i class="fa-solid fa-scale-balanced text-amber-300"></i>
                                <span>Xem / Kháng vi phạm</span>
                            </button>
                            <button type="button" id="tfCpRefreshBtn" class="px-3 py-1.5 rounded-lg bg-[#0d9488] hover:bg-[#0f766e] border border-teal-300/50 text-white text-xs font-semibold transition flex items-center gap-1.5 shadow active:scale-95">
                                <i class="fa-solid fa-arrows-rotate"></i>
                                <span>Tải lại</span>
                            </button>
                            <button type="button" onclick="document.getElementById('tfModalCheckPost').classList.add('hidden')" class="w-8 h-8 rounded-lg bg-slate-800 hover:bg-rose-600 text-slate-300 hover:text-white flex items-center justify-center transition border border-slate-700 shadow-sm">
                                <i class="fa-solid fa-xmark text-sm"></i>
                            </button>
                        </div>
                    </div>

                    <!-- Filter Toolbar (1:1 index.html L1814-1937) -->
                    <div class="px-3 py-1.5 bg-[#080d1a] border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 flex-shrink-0 text-xs select-none">
                        <div class="flex items-center gap-1.5 overflow-x-auto py-0.5">
                            <button type="button" data-tf-cp-flt="all" class="tf-cp-flt px-2.5 py-1 rounded-lg text-xs font-bold transition flex items-center gap-1.5 bg-cyan-600 text-white shadow-sm cursor-pointer border border-cyan-500 whitespace-nowrap">
                                <span>Tất cả</span>
                                <span id="tfCpCntAll" class="px-1.5 py-0.2 rounded-md bg-cyan-800/90 text-white text-[11px] font-black font-mono">0</span>
                            </button>
                            <button type="button" data-tf-cp-flt="public" class="tf-cp-flt px-2.5 py-1 rounded-lg text-xs font-bold transition flex items-center gap-1.5 bg-emerald-950/60 border border-emerald-800/60 text-emerald-300 hover:bg-emerald-900/60 cursor-pointer whitespace-nowrap">
                                <span>🌐 Công khai</span>
                                <span id="tfCpCntPub" class="px-1.5 py-0.2 rounded-md bg-emerald-900/80 text-emerald-200 text-[11px] font-black font-mono">0</span>
                            </button>
                            <button type="button" data-tf-cp-flt="private" class="tf-cp-flt px-2.5 py-1 rounded-lg text-xs font-bold transition flex items-center gap-1.5 bg-rose-950/60 border border-rose-800/60 text-rose-300 hover:bg-rose-900/60 cursor-pointer whitespace-nowrap">
                                <span>🔒 Riêng tư</span>
                                <span id="tfCpCntPriv" class="px-1.5 py-0.2 rounded-md bg-rose-900/80 text-rose-200 text-[11px] font-black font-mono">0</span>
                            </button>
                            <button type="button" data-tf-cp-flt="friends" class="tf-cp-flt px-2.5 py-1 rounded-lg text-xs font-bold transition flex items-center gap-1.5 bg-amber-950/60 border border-amber-800/60 text-amber-300 hover:bg-amber-900/60 cursor-pointer whitespace-nowrap">
                                <span>👥 Bạn bè</span>
                                <span id="tfCpCntFri" class="px-1.5 py-0.2 rounded-md bg-amber-900/80 text-amber-200 text-[11px] font-black font-mono">0</span>
                            </button>
                            <button type="button" data-tf-cp-flt="penalty" class="tf-cp-flt px-2.5 py-1 rounded-lg text-xs font-bold transition flex items-center gap-1.5 bg-purple-950/60 border border-purple-800/60 text-purple-300 hover:bg-purple-900/60 cursor-pointer whitespace-nowrap">
                                <span>⚠️ Trùng &amp; Phạt</span>
                                <span id="tfCpCntPen" class="px-1.5 py-0.2 rounded-md bg-purple-900/80 text-purple-200 text-[11px] font-black font-mono">0</span>
                            </button>
                        </div>
                        <div class="flex items-center gap-2 flex-shrink-0">
                            <div class="relative inline-block">
                                <button type="button" id="tfCpBulkBtn" class="px-3 py-1.5 rounded-lg text-xs font-black bg-gradient-to-r from-cyan-600 via-indigo-600 to-purple-600 hover:from-cyan-500 hover:to-purple-500 text-white shadow-md border border-cyan-400/50 flex items-center gap-1.5 transition active:scale-95 whitespace-nowrap cursor-pointer">
                                    <i class="fa-solid fa-bolt text-amber-300"></i>
                                    <span>Thao Tác Toàn Kênh</span>
                                    <i class="fa-solid fa-chevron-down text-[9px] ml-0.5"></i>
                                </button>
                                <div id="tfCpBulkMenu" class="hidden absolute right-0 mt-1.5 w-60 bg-[#080d1a] border border-slate-700/90 rounded-2xl shadow-2xl p-2 z-50 space-y-1 text-left">
                                    <div class="px-2 py-1 text-[11px] font-extrabold text-cyan-400 uppercase tracking-wider flex items-center gap-1.5 border-b border-slate-800 pb-1.5 mb-1">
                                        <i class="fa-solid fa-wand-magic-sparkles text-xs"></i>
                                        <span>Chạy Full Toàn Kênh</span>
                                    </div>
                                    <button type="button" data-tf-cp-full="1" class="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-bold text-emerald-300 hover:bg-emerald-950/80 flex items-center gap-2 transition cursor-pointer"><i class="fa-solid fa-earth-americas text-emerald-400 w-4 text-center"></i><span>Công khai toàn bộ video</span></button>
                                    <button type="button" data-tf-cp-full="2" class="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-bold text-rose-300 hover:bg-rose-950/80 flex items-center gap-2 transition cursor-pointer"><i class="fa-solid fa-lock text-rose-400 w-4 text-center"></i><span>Riêng tư (Ẩn) toàn bộ video</span></button>
                                    <button type="button" data-tf-cp-full="3" class="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-bold text-amber-300 hover:bg-amber-950/80 flex items-center gap-2 transition cursor-pointer"><i class="fa-solid fa-user-group text-amber-400 w-4 text-center"></i><span>Bạn bè toàn bộ video</span></button>
                                    <button type="button" data-tf-cp-full="4" class="w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-bold text-red-400 hover:bg-red-950/80 flex items-center gap-2 transition cursor-pointer border-t border-slate-800/80 pt-1.5 mt-1"><i class="fa-solid fa-trash-can text-red-500 w-4 text-center"></i><span>Xóa sạch toàn bộ video</span></button>
                                </div>
                            </div>
                            <div class="relative w-56 flex-shrink-0">
                                <i class="fa-solid fa-magnifying-glass text-slate-400 text-xs absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"></i>
                                <input id="tfCpSearch" type="search" placeholder="Lọc tiêu đề hoặc aweme_id..." class="w-full bg-slate-900 border border-slate-700/80 rounded-lg pl-7 pr-2.5 py-1 text-xs text-slate-200 focus:outline-none focus:border-cyan-400 placeholder-slate-500 font-medium" />
                            </div>
                        </div>
                    </div>

                    <!-- Batch Action Bar (1:1 index.html L1940-1962) -->
                    <div id="tfCpBatchBar" class="hidden p-2.5 px-4 bg-cyan-950/90 border-b border-cyan-800/80 flex items-center justify-between gap-3 text-xs flex-shrink-0">
                        <div class="flex items-center gap-2 text-cyan-200 font-bold">
                            <i class="fa-solid fa-check-double text-cyan-400"></i>
                            <span>Đã chọn: <span id="tfCpBatchCount" class="text-white font-extrabold">0</span> video</span>
                        </div>
                        <div class="flex items-center gap-2 flex-wrap">
                            <button type="button" data-tf-cp-batch="vis:2" class="px-2.5 py-1 rounded-lg bg-rose-900 hover:bg-rose-800 text-rose-200 font-bold transition flex items-center gap-1 shadow-sm"><i class="fa-solid fa-lock"></i><span id="tfCpBatchHideLbl">Ẩn 0 video</span></button>
                            <button type="button" data-tf-cp-batch="vis:3" class="px-2.5 py-1 rounded-lg bg-amber-900 hover:bg-amber-800 text-amber-200 font-bold transition flex items-center gap-1 shadow-sm"><i class="fa-solid fa-user-group"></i><span id="tfCpBatchFriLbl">Chuyển bạn bè (0)</span></button>
                            <button type="button" data-tf-cp-batch="vis:1" class="px-2.5 py-1 rounded-lg bg-emerald-900 hover:bg-emerald-800 text-emerald-200 font-bold transition flex items-center gap-1 shadow-sm"><i class="fa-solid fa-earth-americas"></i><span id="tfCpBatchPubLbl">Công khai 0 video</span></button>
                            <button type="button" data-tf-cp-batch="delete" class="px-2.5 py-1 rounded-lg bg-red-700 hover:bg-red-600 text-white font-bold transition flex items-center gap-1 shadow-sm"><i class="fa-solid fa-trash-can"></i><span id="tfCpBatchDelLbl">Xóa 0 video</span></button>
                            <button type="button" id="tfCpBatchClear" class="text-slate-400 hover:text-white px-2 py-1 text-[11px] underline">Bỏ chọn</button>
                        </div>
                    </div>

                    <!-- Table Body (AUTO-FIT THEO SỐ DÒNG, KHÔNG ĐỂ KHOẢNG TRỐNG THỪA) -->
                    <div id="tfCpTableScroll" class="overflow-y-auto overflow-x-auto relative custom-scrollbar">
                        <table class="w-full text-left border-collapse text-xs whitespace-nowrap table-fixed min-w-[1340px]">
                            <thead class="bg-slate-950 sticky top-0 z-10 border-b border-slate-800 text-slate-300 font-bold text-[11px] uppercase tracking-wider select-none shadow-sm">
                                <tr>
                                    <th class="py-1.5 px-2 w-16 text-center border-r border-slate-800">
                                        <div class="flex items-center justify-center gap-1">
                                            <input type="checkbox" id="tfCpChkAll" class="rounded bg-slate-900 border-slate-700 text-cyan-500 focus:ring-0 cursor-pointer" />
                                            <span>Chọn</span>
                                        </div>
                                    </th>
                                    <th class="py-1.5 px-1 w-9 text-center border-r border-slate-800">#</th>
                                    <th class="py-1.5 px-1 w-16 text-center border-r border-slate-800">Ảnh bìa</th>
                                    <th class="py-1.5 px-3 w-[270px] text-center border-r border-slate-800">Mô tả &amp; Thời gian</th>
                                    <th class="py-1.5 px-1.5 w-24 text-center border-r border-slate-800">Views</th>
                                    <th class="py-1.5 px-1 w-28 text-center border-r border-slate-800">Chỉ số phụ</th>
                                    <th class="py-1.5 px-1 w-16 text-center border-r border-slate-800">Quốc gia</th>
                                    <th class="py-1.5 px-1 w-20 text-center border-r border-slate-800">Shadowban</th>
                                    <th class="py-1.5 px-2 w-36 text-center border-r border-slate-800">Án phạt</th>
                                    <th class="py-1.5 px-2 w-28 text-center border-r border-slate-800">Trạng thái</th>
                                    <th class="py-1.5 px-1 w-40 text-center border-r border-slate-800">aweme_id</th>
                                    <th class="py-1.5 px-2 w-32 text-center">Thao tác</th>
                                </tr>
                            </thead>
                            <tbody id="tfCpTbody" class="divide-y divide-slate-800/80 text-slate-200 font-medium"></tbody>
                        </table>
                    </div>

                    <!-- Footer Toolbar (1:1 DESKTOP APP — SCREENSHOT 4) -->
                    <div id="tfCpFooter" class="px-3 py-2 sm:px-4 border-t border-slate-800 bg-[#080d1a] flex flex-col sm:flex-row items-center justify-between gap-2 flex-shrink-0 text-xs text-slate-300">
                        <div id="tfCpFooterText" class="flex items-center gap-2">Hiển thị 0 / 0 video trên kênh.</div>
                        <div class="flex items-center gap-2 flex-wrap">
                            <div class="flex items-center gap-1.5">
                                <div id="tfCpCountSpin" data-tip="Nhập số video muốn chọn từ đầu danh sách. Nhập 0 để chọn tất cả video đang hiển thị.">
                                    <input id="tfCpSelectCount" type="text" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="Tất cả" aria-label="Số video muốn chọn">
                                    <div class="tf-cp-count-steps">
                                        <button type="button" data-tf-cp-step="1" aria-label="Tăng số video">▴</button>
                                        <button type="button" data-tf-cp-step="-1" aria-label="Giảm số video">▾</button>
                                    </div>
                                </div>
                                <span class="text-slate-300 font-semibold">video</span>
                            </div>
                            <button type="button" id="tfCpSelectAllBtn" class="px-3.5 py-2 rounded-xl bg-[#0d6e6e] hover:bg-[#0f766e] border border-teal-400/60 text-white font-extrabold transition flex items-center gap-1.5 shadow active:scale-95">
                                <span>Chọn tất cả (0/0)</span>
                            </button>
                            <button type="button" id="tfCpQuickAppealBtn" class="px-3.5 py-2 rounded-xl bg-[#dc2646] hover:bg-[#e11d48] border border-rose-400/60 text-white font-extrabold transition flex items-center gap-1.5 shadow active:scale-95">
                                <i class="fa-solid fa-bolt text-amber-300"></i>
                                <span>Gửi kháng nghị nhanh</span>
                            </button>
                            <div class="relative inline-block">
                                <button type="button" id="tfCpFooterBatchBtn" class="px-3.5 py-2 rounded-xl bg-[#6d4aff] hover:bg-[#7c3aed] border border-indigo-300/60 text-white font-extrabold transition flex items-center gap-1.5 shadow active:scale-95">
                                    <i class="fa-solid fa-bolt text-amber-300"></i>
                                    <span>Thao tác hàng loạt</span>
                                    <i class="fa-solid fa-caret-down text-[11px]"></i>
                                </button>
                                <div id="tfCpFooterBatchMenu" class="hidden absolute right-0 bottom-full mb-2 w-56 bg-[#0b1329] border border-indigo-400/50 rounded-xl shadow-2xl p-1.5 z-50 space-y-1 text-left">
                                    <button type="button" data-tf-cp-batch="vis:1" class="w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-bold text-emerald-300 hover:bg-emerald-950/80 flex items-center gap-2"><i class="fa-solid fa-earth-americas w-4 text-center"></i><span>Công khai video đã chọn</span></button>
                                    <button type="button" data-tf-cp-batch="vis:2" class="w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-bold text-rose-300 hover:bg-rose-950/80 flex items-center gap-2"><i class="fa-solid fa-lock w-4 text-center"></i><span>Ẩn (Riêng tư) video đã chọn</span></button>
                                    <button type="button" data-tf-cp-batch="vis:3" class="w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-bold text-amber-300 hover:bg-amber-950/80 flex items-center gap-2"><i class="fa-solid fa-user-group w-4 text-center"></i><span>Chuyển Bạn bè đã chọn</span></button>
                                    <button type="button" data-tf-cp-batch="delete" class="w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-bold text-red-400 hover:bg-red-950/80 flex items-center gap-2 border-t border-slate-800 pt-1.5 mt-1"><i class="fa-solid fa-trash-can w-4 text-center"></i><span>Xoá video đã chọn</span></button>
                                </div>
                            </div>
                            <button type="button" id="tfCpLoadMoreBtn" class="px-3 py-2 rounded-xl bg-cyan-700 hover:bg-cyan-600 text-white font-bold transition flex items-center gap-1.5 shadow-sm active:scale-95">
                                <i class="fa-solid fa-arrow-down"></i>
                                <span>Tải thêm video</span>
                            </button>
                            <button type="button" onclick="document.getElementById('tfModalCheckPost').classList.add('hidden')" class="px-4 py-2 rounded-xl bg-[#dc2646] hover:bg-[#e11d48] border border-rose-400/60 text-white font-extrabold transition shadow">Đóng</button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- MODAL: ĐĂNG NHẬP TIKTOK (AUTO LOGIN OUTLOOK OAUTH2 + MỞ TAY) -->
            <div id="tfModalAutoLogin" class="hidden fixed inset-0 z-[135] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4" onclick="if(event.target===this)this.classList.add('hidden')">
                <div class="w-full max-w-[580px] rounded-2xl border border-indigo-500/60 bg-[#101528] p-4 space-y-3.5 text-xs text-slate-200 shadow-2xl">
                    <div class="flex items-center justify-between border-b border-slate-700 pb-2.5">
                        <h3 class="text-sm font-extrabold text-indigo-300">🔐 Đăng nhập TikTok</h3>
                        <button type="button" onclick="document.getElementById('tfModalAutoLogin').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-slate-800 hover:bg-rose-600 text-white font-bold">×</button>
                    </div>
                    <p id="tfAlMethodHint" class="text-slate-300"></p>
                    <div id="tfAlStatusBanner" class="hidden rounded-xl border border-cyan-500/50 bg-cyan-950/50 p-3 space-y-1.5">
                        <div class="flex items-center justify-between font-bold text-cyan-200">
                            <span id="tfAlStatusMsg">Đang chạy…</span>
                            <span id="tfAlProgressTxt" class="font-mono">0/0</span>
                        </div>
                        <div class="w-full h-2 rounded bg-slate-800 overflow-hidden"><div id="tfAlProgressBar" class="h-full bg-cyan-400 transition-all" style="width:0%"></div></div>
                    </div>
                    <div class="space-y-1.5">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <span class="font-bold text-slate-300">Danh sách tài khoản sẽ đăng nhập</span>
                            <span id="tfAlAccountCount" role="status" class="rounded-md border border-cyan-900 bg-cyan-950/60 px-2 py-1 font-bold text-cyan-200 tabular-nums"></span>
                        </div>
                        <div id="tfAlChannelList" class="max-h-56 overflow-y-auto custom-scrollbar divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-950/80"></div>
                    </div>
                    <div id="tfAlResultsBox" class="hidden max-h-36 overflow-y-auto custom-scrollbar rounded-xl border border-slate-800 bg-slate-950 p-2.5 space-y-1 font-mono text-[11px]"></div>
                    <div class="flex items-stretch gap-1.5 overflow-x-auto pt-2 border-t border-slate-800">
                        <button type="button" id="tfAlManualOpenBtn" class="tf-btn grow shrink-0 bg-sky-700" style="white-space:nowrap;padding-inline:7px">🌐 Mở Chrome đăng nhập tay</button>
                        <button type="button" id="tfAlStopBtn" disabled class="tf-btn grow shrink-0 bg-rose-700" style="display:none;white-space:nowrap;padding-inline:7px">⏹ Dừng Auto Login</button>
                        <button type="button" id="tfAlStartBtn" class="tf-btn grow shrink-0" style="white-space:nowrap;padding-inline:7px;background:linear-gradient(135deg,#2563eb,#7c3aed);">⚡ Đăng nhập TikTok tự động</button>
                    </div>
                </div>
            </div>

            <!-- MODAL: CUSTOM DESKTOP DIALOG HOST (1:1 MỌI BẢNG TỪ APP GỐC) -->
            <div id="tfModalCheckResult" class="hidden fixed inset-0 z-[145] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4" onclick="if(event.target===this)this.classList.add('hidden')">
                <div id="tfModalCheckDialogBox" class="w-full max-w-3xl">
                    <div id="tfCheckResultDefaultWrap" class="rounded-2xl border border-cyan-500/60 bg-[#101528] p-5 space-y-3 text-xs text-slate-200 shadow-2xl">
                        <div class="flex items-center justify-between border-b border-slate-700 pb-2.5">
                            <h3 id="tfCheckResultTitle" class="text-sm font-extrabold text-cyan-300">Kết quả</h3>
                            <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-slate-800 hover:bg-rose-600 text-white font-bold">×</button>
                        </div>
                        <div id="tfCheckResultBody" class="max-h-[75vh] overflow-y-auto custom-scrollbar space-y-3"></div>
                    </div>
                    <div id="tfCheckResultCustomWrap" class="hidden"></div>
                </div>
            </div>

            <!-- GLOBAL LOADING OVERLAY (1:1 TOOL GỐC — SCREENSHOT 2) -->
            <div id="tfGlobalOverlay" class="hidden fixed inset-0 z-[180] bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4">
                <div class="w-max max-w-full rounded-2xl border border-slate-500/40 px-8 py-7 shadow-[0_24px_60px_rgba(0,0,0,0.85)] text-center space-y-2.5" style="background:linear-gradient(145deg,#181f1e 0%,#141a1d 60%,#251d1a 100%);">
                    <div id="tfOverlayTitle" class="text-lg font-extrabold text-white tracking-tight">Đang tải dữ liệu...</div>
                    <div id="tfOverlaySub" class="text-sm font-semibold text-slate-200"></div>
                    <div class="pt-2 flex justify-center">
                        <div class="w-8 h-8 rounded-full border-[3px] border-transparent border-t-sky-400 border-r-sky-400 animate-spin"></div>
                    </div>
                </div>
            </div>
        `;
        mainEl.appendChild(sec);

        // Keep floating menus above workspace overlays.
        const um = byId('tfUtilitiesMenu');
        if (um) document.body.appendChild(um);
        if (!byId('tfCustomDropdownMenu')) {
            const dm = document.createElement('div');
            dm.id = 'tfCustomDropdownMenu';
            dm.className = 'hidden fixed z-[175] tf-util-menu p-1.5 space-y-0.5 max-h-[340px] overflow-y-auto custom-scrollbar';
            document.body.appendChild(dm);
        }
    }

    let customDropKey = '';
    function closeFloatingMenus() {
        byId('tfUtilitiesMenu')?.classList.add('hidden');
        byId('tfCustomDropdownMenu')?.classList.add('hidden');
        const trigger = byId(customDropKey);
        if (trigger?.hasAttribute('aria-expanded')) trigger.setAttribute('aria-expanded', 'false');
        customDropKey = '';
    }
    function openCustomDropdown(anchorEl, itemsHtml, { align = 'center', minWidth = 0, key = '' } = {}) {
        const menu = byId('tfCustomDropdownMenu');
        if (!menu || !anchorEl) return;
        const dropKey = key || anchorEl.id || anchorEl.getAttribute('data-tf-route-btn') || '';
        const alreadyOpenForSame = !menu.classList.contains('hidden') && Boolean(dropKey) && customDropKey === dropKey;
        closeFloatingMenus();
        if (alreadyOpenForSame) return;
        customDropKey = dropKey;
        menu.innerHTML = itemsHtml;
        menu.style.visibility = 'hidden';
        menu.classList.remove('hidden');
        const rect = anchorEl.getBoundingClientRect();
        menu.style.minWidth = `${Math.max(Math.round(rect.width), minWidth)}px`;
        const mw = menu.offsetWidth;
        const mh = menu.offsetHeight;
        let left = align === 'right'
            ? (rect.right - mw)
            : (align === 'left' ? rect.left : (rect.left + rect.width / 2 - mw / 2));
        left = Math.max(8, Math.min(window.innerWidth - mw - 8, left));
        let top = rect.bottom + 4;
        if (top + mh > window.innerHeight - 8 && rect.top - mh - 4 >= 8) {
            top = rect.top - mh - 4;
        }
        menu.style.left = `${Math.round(left)}px`;
        menu.style.top = `${Math.round(top)}px`;
        menu.style.visibility = 'visible';
    }
    window.addEventListener('scroll', (e) => {
        if (e.target && (e.target.id === 'tfCustomDropdownMenu' || e.target.id === 'tfUtilitiesMenu')) return;
        closeFloatingMenus();
    }, true);

    function styledSelectLabel(option) {
        const flag = option.dataset.groupRegion === undefined ? '' : option.value === 'all'
            ? '<i class="fa-solid fa-globe text-sky-300 w-4"></i>'
            : regionFlagImg(option.dataset.groupRegion, 'w-4 h-3 shrink-0', '<span class="text-emerald-300 shrink-0">✓</span>');
        return `<span class="tf-select-label">${flag}<span>${esc(option.label)}</span></span>`;
    }

    function syncStyledSelect(select) {
        const button = byId(select.id + 'Button');
        if (!button) return;
        const option = select.selectedOptions[0];
        button.disabled = select.disabled || !select.options.length;
        button.innerHTML = `${option ? styledSelectLabel(option) : '<span>Chưa có lựa chọn</span>'}<i class="fa-solid fa-chevron-down text-[9px] shrink-0" aria-hidden="true"></i>`;
    }

    function styleSelect(id, label, group = false) {
        const select = byId(id);
        if (!select) return;
        const button = document.createElement('button');
        button.id = id + 'Button';
        button.type = 'button';
        button.className = 'tf-select-button' + (group ? ' tf-select-group' : '');
        button.title = label;
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', 'false');
        button.setAttribute('aria-label', label);
        select.classList.add('hidden');
        select.after(button);
        select.addEventListener('change', () => syncStyledSelect(select));
        button.onclick = (event) => {
            event.stopPropagation();
            const options = [...select.options].filter((option) => !option.hidden && !option.disabled);
            const items = options.map((option) => `<button type="button" role="menuitemradio" aria-checked="${option.selected}"
                class="tf-util-item ${option.selected ? 'active' : ''}" data-tf-select-option="${option.index}">${styledSelectLabel(option)}</button>`).join('');
            openCustomDropdown(button, items);
            const menu = byId('tfCustomDropdownMenu');
            if (customDropKey !== button.id || !menu) return;
            button.setAttribute('aria-expanded', 'true');
            const choices = [...menu.querySelectorAll('[data-tf-select-option]')];
            for (const [index, choice] of choices.entries()) {
                choice.onclick = () => {
                    select.selectedIndex = Number(choice.dataset.tfSelectOption);
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                    closeFloatingMenus();
                    button.focus({ preventScroll: true });
                };
                choice.onkeydown = (key) => {
                    if (key.key === 'Escape') {
                        key.stopPropagation();
                        closeFloatingMenus();
                        button.focus({ preventScroll: true });
                    } else if (key.key === 'ArrowUp' || key.key === 'ArrowDown') {
                        key.preventDefault();
                        choices[(index + (key.key === 'ArrowUp' ? -1 : 1) + choices.length) % choices.length]?.focus();
                    }
                };
            }
            if (event.detail === 0) (choices.find((choice) => choice.getAttribute('aria-checked') === 'true') || choices[0])?.focus();
        };
        syncStyledSelect(select);
    }

    // ── API Calls ───────────────────────────────────────────────────────
    async function apiState(wantFrames = false, agentId = selectedAgentId) {
        const params = new URLSearchParams();
        if (wantFrames) params.set('frames', '1');
        if (agentId) params.set('agent_id', agentId);
        const res = await fetch('/api/uploader-agent/state?' + params, { headers: authHeaders() });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return await res.json();
    }

    async function apiCmd(action, payload = {}, waitSec = undefined, agentId = undefined, signal = undefined) {
        if (action === 'start_channels' || action === 'start_group_upload') {
            payload = { ...payload, overrides: { open_folder_upload_monitor: folderMonitorEnabled(), ...payload.overrides } };
        }
        const body = { action, payload };
        if (waitSec !== undefined) body.wait_sec = waitSec;
        const target = agentId || selectedAgentId || latestState?.selected_agent_id || latestState?.snapshot?.machine?.agent_id;
        if (selectedAgentId && !agentId && latestState?.selected_agent_id !== selectedAgentId) {
            throw new Error('Đang kết nối máy đã chọn. Hãy chờ máy báo Online.');
        }
        if (target) body.agent_id = target;
        const res = await fetch('/api/uploader-agent/command', {
            method: 'POST', headers: authHeaders(), body: JSON.stringify(body), signal,
        });
        const data = await res.json().catch(() => ({ ok: false, error: 'HTTP ' + res.status }));
        if (!res.ok || !data.ok) {
            const error = new Error(data.error || ('Lỗi ' + res.status));
            error.status = res.status;
            throw error;
        }
        return data.result;
    }

    async function downloadBatInstaller() {
        try {
            const res = await fetch('/api/uploader-agent/download-installer', {
                method: 'POST', headers: authHeaders(),
                body: JSON.stringify({ server_url: window.location.origin, autostart: true }),
            });
            if (!res.ok) {
                const failure = await res.json().catch(() => ({}));
                throw new Error(failure.error || 'Không tải được bộ cài Web Agent.');
            }
            const blob = await res.blob();
            const version = (await blob.text()).match(/^title TikFlow Web Agent - BAT (v\d+)\r?$/m)?.[1];
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = version ? `Cai_TikFlow_Web_Agent_${version}.bat` : 'Cai_TikFlow_Web_Agent.bat';
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
            toast('Đã tải file cài Web Agent cho PC này. Chỉ gửi file cho đúng máy cần ghép nối.', 'success');
        } catch (e) { toast(e.message, 'error'); }
    }

    // ── Helpers ─────────────────────────────────────────────────────────
    function uploaderGroupPreference(key, scope, value) {
        const storageKey = `tikflow:${key}:${scope}`;
        try {
            if (value === undefined) return localStorage.getItem(storageKey) || '';
            localStorage.setItem(storageKey, value);
        } catch (_) {}
        return '';
    }

    function channelsInGroup(snap, groupId = selectedGroupId) {
        const all = snap?.channels || [];
        if (!groupId || groupId === 'all') return all;
        if (groupId === ungroupedFilter) {
            const groupIds = new Set((snap?.groups || []).map(group => group.id));
            return all.filter(channel => !groupIds.has(channel.group_id));
        }
        return all.filter(channel => channel.group_id === groupId);
    }

    function getScopedChannels(snap) {
        const q = searchQuery.trim().toLowerCase();
        return channelsInGroup(snap).filter((c) => {
            if (!q) return true;
            return (c.username || '').toLowerCase().includes(q)
                || (c.display_name || '').toLowerCase().includes(q)
                || (c.email || '').toLowerCase().includes(q)
                || (c.folder || '').toLowerCase().includes(q);
        });
    }

    function avatarHtml(ch, idx) {
        if (ch.avatar_b64) {
            return `<img src="data:image/jpeg;base64,${ch.avatar_b64}" class="w-7 h-7 rounded-full object-cover border border-white/30 mx-auto" alt="" />`;
        }
        const raw = (ch.display_name || ch.username || 'TK').replace(/^@/, '').trim();
        const letters = raw.slice(0, 2).toUpperCase();
        const bg = AVATAR_COLORS[idx % AVATAR_COLORS.length];
        return `<div class="w-7 h-7 rounded-full mx-auto flex items-center justify-center font-black text-[10px] text-white border border-white/30 shadow" style="background:${bg}">${esc(letters)}</div>`;
    }

    function switchLeftNav(nav) {
        activeNav = nav;
        try { localStorage.setItem('tf_uploader_active_nav:' + workspaceOwner, nav); } catch (_) {}
        document.querySelectorAll('[data-tf-nav]').forEach((b) => {
            b.classList.toggle('active', b.getAttribute('data-tf-nav') === nav);
        });
        const pages = {
            dashboard: 'tfPageDashboard',
            stats: 'tfPageStats',
            youtube_watch: 'tfPageYoutube',
            check_dup: 'tfPageCheckDup',
            auto_dedup: 'tfPageAutoDedup',
            calendar: 'tfPageCalendar',
            settings: 'tfPageSettings',
        };
        Object.entries(pages).forEach(([k, id]) => byId(id)?.classList.toggle('hidden', k !== nav));
        if (nav !== 'check_dup') window.closeUploaderGroupDetail?.();
        const youtube = nav === 'youtube_watch';
        for (const [element, dashboardSlot, youtubeSlot] of [
            ['tfAccountTools', 'tfDashToolsSlot', 'tfYoutubeToolsSlot'],
            ['tfFolderUploadOptions', 'tfDashOptionsSlot', 'tfYoutubeOptionsSlot'],
        ]) {
            const node = byId(element);
            const slot = byId(youtube ? youtubeSlot : dashboardSlot);
            if (node && slot && node.parentElement !== slot) slot.appendChild(node);
        }
        byId('tfSummaryCards')?.classList.toggle('hidden', !['dashboard', 'stats'].includes(nav));
        if (nav === 'auto_dedup') refreshState(true);
        if (nav === 'settings' && !activePresetName && latestState?.snapshot?.presets?.length) {
            loadPreset(latestState.snapshot.presets[0].name);
        }
        renderAll();
    }

    // ── Render All ──────────────────────────────────────────────────────
    function renderAll() {
        const st = latestState;
        const online = Boolean(st?.online);
        const isHost = Boolean(st?.is_host_pc);
        const snap = st?.snapshot || null;
        byId('tiktokUploaderWorkspace')?.classList.toggle('tf-awaiting-snapshot', !snap);
        if (st && snap && workspaceOwner) {
            try {
                sessionStorage.setItem('tikflow:uploader_cache:' + workspaceOwner, JSON.stringify(st));
            } catch (_) {}
        }
        if (st) {
            window.markStudioBootReady?.('activeTab');
        }
        const agentPicker = byId('tfAgentPicker');
        if (agentPicker) {
            const agents = st?.agents || [];
            agentPicker.classList.toggle('hidden', agents.length < 2);
            const options = agents.map(agent =>
                `<option value="${esc(agent.agent_id)}" ${agent.online ? '' : 'disabled'}>${esc(agent.hostname)} · ${agent.online ? 'Online' : 'Offline'}</option>`
            ).join('');
            if (agentPicker.dataset.options !== options) {
                agentPicker.innerHTML = options;
                agentPicker.dataset.options = options;
            }
            agentPicker.value = st?.selected_agent_id || '';
            agentPicker.onchange = () => {
                selectedAgentId = agentPicker.value;
                agentSelectedManually = true;
                closeUploadMonitorModal();
                selectedChannelIds.clear();
                uploadSettingEdits.clear();
                channelRouteEdits.clear();
                refreshState();
            };
        }

        // Top Host Pill
        const pill = byId('tfHostStatusPill');
        if (pill) {
            if (online && snap) {
                const m = snap.machine || {};
                pill.className = 'px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-emerald-950/90 border border-emerald-500/60 text-emerald-300';
                pill.textContent = `● ONLINE · ${m.hostname || 'Host PC'} · ${m.gpu_name || 'GPU'}`;
            } else if (isHost) {
                pill.className = 'px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-amber-950/90 border border-amber-500/60 text-amber-200 animate-pulse';
                pill.textContent = '● Đang tự khởi động lõi máy chủ…';
            } else {
                pill.className = 'px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-rose-950/90 border border-rose-500/60 text-rose-300';
                pill.textContent = '● Máy khách chưa kết nối';
            }
        }
        const chromium = snap?.components?.find(component => component.id === 'chromium');
        const htBrowser = snap?.components?.find(component => component.id === 'ht_browser');
        const browserReady = chromium?.required === false ? htBrowser?.installed : chromium?.installed;
        const browserInstall = chromium?.install_job;
        const installingBrowser = browserInstall?.status === 'running';
        byId('tfRemoteOfflineBanner').classList.toggle('hidden', !st || isHost || online);
        byId('tfSetupAgentStatus').textContent = online ? 'Online' : 'Chưa kết nối';
        byId('tfSetupBrowserStatus').textContent = !online ? 'Chờ Web Agent Online'
            : installingBrowser ? (browserInstall.message || 'Đang tải…')
            : browserInstall?.status === 'error' ? (browserInstall.message || 'Cài đặt lỗi. Hãy thử lại.')
            : !snap ? 'Đang kiểm tra máy'
            : browserReady ? 'Đã sẵn sàng' : 'Chưa cài';
        byId('tfSetupInstallBrowser').disabled = !online || !chromium?.can_install || Boolean(browserReady) || installingBrowser;
        byId('tfSetupDownloadAgent').classList.toggle('hidden', online);
        for (const [componentId, labelId] of [['ffmpeg', 'Ffmpeg'], ['render_engine', 'Render'], ['yt_dlp', 'Ytdlp']]) {
            const component = snap?.components?.find(item => item.id === componentId);
            const job = component?.install_job;
            byId(`tfSetup${labelId}Status`).textContent = !online ? 'Chờ Web Agent Online'
                : job?.status === 'running' ? (job.message || 'Đang tải…')
                : job?.status === 'error' ? (job.message || 'Cài đặt lỗi. Hãy thử lại.')
                : !component ? 'Đang kiểm tra máy'
                : component.installed ? 'Đã có' : 'Chưa cài';
            if (componentId === 'ffmpeg') {
                byId('tfSetupInstallFfmpeg').disabled = !online || !component?.can_install ||
                    Boolean(component.installed) || job?.status === 'running';
            }
        }

        if (!snap) return;
        reportCheckCompletions(snap);

        // Auto-select first group (e.g. Mỹ) just like desktop app!
        const groups = snap.groups || [];
        const groupScope = groupStateScope(latestState);
        if (selectedGroupScope !== groupScope) {
            selectedGroupScope = groupScope;
            selectedGroupId = uploaderGroupPreference('selected-group', groupScope);
            selectedChannelIds.clear();
        }
        if (!selectedGroupId && groups.length) {
            selectedGroupId = groups[0].id;
        } else if (latestState.online !== false && Array.isArray(snap.groups)
                   && selectedGroupId && !['all', ungroupedFilter].includes(selectedGroupId)
                   && !groups.some(group => group.id === selectedGroupId)) {
            selectedGroupId = channelsInGroup(snap, ungroupedFilter).length ? ungroupedFilter : 'all';
            uploaderGroupPreference('selected-group', groupScope, selectedGroupId);
            selectedChannelIds.clear();
        }

        const m = snap.machine || {};
        const hwEl = byId('tfSidebarHardware');
        if (hwEl) {
            const rawGpu = String(m.gpu_name || 'CPU').trim();
            const shortGpu = rawGpu
                .replace(/^NVIDIA\s+GeForce\s+/i, '')
                .replace(/^NVIDIA\s+/i, '')
                .replace(/^AMD\s+Radeon(?:\(TM\))?\s+/i, '')
                .replace(/^Intel(?:\(R\))?\s+/i, 'Intel ')
                .replace(/\s+Laptop\s+GPU$/i, '')
                .trim() || rawGpu;
            const vTot = Number(m.vram_total_gb || 0);
            const vUsed = Number(m.vram_used_gb || 0);
            const vPct = Number(m.vram_used_percent || 0);
            const vTotStr = Number.isInteger(vTot) ? String(vTot) : vTot.toFixed(1).replace(/\.0$/, '');
            const vramHtml = vTot > 0
                ? `<div class="text-cyan-300 font-semibold whitespace-nowrap">VRAM ${vUsed.toFixed(1)}/${vTotStr}GB (${Math.round(vPct)}%)</div>`
                : '';
            hwEl.innerHTML = `<div class="text-emerald-300 font-bold leading-snug break-words" title="${esc(rawGpu)}">GPU: ${esc(shortGpu)}</div>${vramHtml}<div>CPU ${m.cpu_percent ?? 0}% · RAM ${m.ram_used_percent ?? 0}%</div>`;
        }

        const activeRun = (snap.active_upload_ids || []).length;
        const navBadge = byId('tuNavActiveBadge');
        if (navBadge) { navBadge.textContent = String(activeRun); navBadge.classList.toggle('hidden', activeRun <= 0); }
        const sideCnt = byId('tfSidebarRunCnt');
        if (sideCnt) { sideCnt.textContent = String(activeRun); sideCnt.classList.toggle('hidden', activeRun <= 0); }

        // Group Dropdown Buttons & Top Orange Run Button (Real Flag PNG Icons — Custom Gradient Menu!)
        const allCh = snap.channels || [];
        const grpCounts = {};
        allCh.forEach((c) => { grpCounts[c.group_id || ''] = (grpCounts[c.group_id || ''] || 0) + 1; });
        const curGrp = groups.find((g) => g.id === selectedGroupId);
        const isUngrouped = selectedGroupId === ungroupedFilter;
        const curGrpFlagHtml = isUngrouped ? '<i class="fa-solid fa-folder-open text-amber-300 text-xs"></i>' : curGrp
            ? regionFlagImg(curGrp.country_region, 'w-5 h-3.5', '<span class="inline-flex items-center justify-center w-4 h-4 rounded bg-emerald-500 text-white text-[10px] font-black">✓</span>')
            : '<i class="fa-solid fa-globe text-sky-300 text-xs"></i>';
        const curGrpLabel = isUngrouped ? `Chưa phân nhóm · ${channelsInGroup(snap).length}`
            : curGrp ? `${curGrp.name} · ${grpCounts[curGrp.id] || 0}` : `Tất cả · ${allCh.length}`;
        ['tfDash', 'tfStats', 'tfYt'].forEach((prefix) => {
            const flag = byId(prefix + 'GroupFlag');
            const label = byId(prefix + 'GroupText');
            if (flag) flag.innerHTML = curGrpFlagHtml;
            if (label) label.textContent = curGrpLabel;
        });

        const topRunLbl = byId('tfTopRunGroupLabel');
        if (topRunLbl) {
            if (activeRun > 0) {
                topRunLbl.innerHTML = `<span>⏹ Đang chạy (${activeRun}) · Dừng</span>`;
            } else if (curGrp) {
                topRunLbl.innerHTML = `${curGrpFlagHtml}<span>Chạy nhóm: ${esc(curGrp.name)}</span>`;
            } else if (isUngrouped) {
                topRunLbl.innerHTML = `${curGrpFlagHtml}<span>Chạy kênh chưa phân nhóm (${channelsInGroup(snap).length})</span>`;
            } else {
                topRunLbl.innerHTML = `<i class="fa-solid fa-rocket text-amber-100"></i><span>Chạy tất cả (${allCh.length})</span>`;
            }
        }

        // Sync checkboxes & parallel select
        const rs = snap.run_settings || {};
        syncUploadCheckboxes(snap);
        if (byId('tfChkHeadless')) byId('tfChkHeadless').checked = !rs.visible_browser;
        if (byId('tfSelParallelBtn')) {
            const pVal = String(rs.parallel_profiles ?? 4);
            byId('tfSelParallelBtn').setAttribute('data-val', pVal);
            if (byId('tfSelParallelText')) byId('tfSelParallelText').textContent = `${pVal} luồng`;
        }

        // 6 Summary Cards (calculated on scoped group just like desktop app!)
        const scoped = getScopedChannels(snap);
        const withProfile = scoped.filter((c) => c.ht_profile_id || c.email).length;
        const scanned = scoped.filter((c) => c.stats?.scanned).length;
        const totalBal = scoped.reduce((s, c) => s + Number(c.monetize?.balance || 0), 0);
        const totalV30 = scoped.reduce((s, c) => s + Number(c.stats?.views_30d || 0), 0);
        const totalLikes = scoped.reduce((s, c) => s + Number(c.stats?.total_likes || 0), 0);
        const totalViol = scoped.reduce((s, c) => s + Number(c.stats?.violations || 0), 0);
        const activeOrScanned = activeRun > 0 ? activeRun : scoped.filter((c) => c.stats?.scanned || c.login_completed).length;

        byId('tfStatTotal').textContent = fmtNum(scoped.length);
        byId('tfStatTotalSub').textContent = `${withProfile}/${scoped.length} kênh có profile Chrome Pro`;
        byId('tfStatActive').textContent = fmtNum(activeOrScanned);
        byId('tfStatActiveSub').textContent = `Đã quét ${scanned}/${scoped.length} kênh`;
        byId('tfStatBalance').textContent = `$${totalBal.toFixed(2)}`;
        byId('tfStatBalanceSub').textContent = `Đã cộng ${scanned}/${scoped.length} kênh`;
        byId('tfStatViews30').textContent = fmtNum(totalV30);
        byId('tfStatViews30Sub').textContent = `30 ngày gần nhất của ${scanned}/${scoped.length} kênh`;
        byId('tfStatLikes').textContent = fmtNum(totalLikes);
        byId('tfStatViolations').textContent = fmtNum(totalViol);

        // Footer PIA line
        byId('tfFooterLeft').textContent = activeRun > 0
            ? `PIA: ${activeRun}/${scoped.length} phiên đang upload trên ${m.hostname || 'PC'}.`
            : `PIA: 0/0 phiên đang dùng có SOCKS5 riêng - user chưa chạy không mở kết nối.`;
        if (activeNav === 'dashboard') renderHiddenFolderLog(snap);

        const selInfo = byId('tfDashSelectedInfo');
        if (selInfo) {
            selInfo.textContent = selectedChannelIds.size ? `Đã chọn ${selectedChannelIds.size} kênh` : '';
            selInfo.classList.toggle('hidden', selectedChannelIds.size === 0);
        }

        if (monitorModalOpen) {
            syncUploadMonitorFromSnap(snap);
            return;
        }
        if (activeNav === 'dashboard') renderDashboardTable(snap, scoped);
        if (activeNav === 'stats') renderStatsTable(snap, scoped);
        if (activeNav === 'youtube_watch') renderYoutubeTable(snap, scoped);
        if (activeNav === 'check_dup') renderUploaderDupBoard();
        if (activeNav === 'auto_dedup') renderAutoMonitor(snap);
        if (activeNav === 'calendar') renderCalendar(snap, allCh);
        if (activeNav === 'settings') renderSettingsPage(snap);
        renderAutoLoginModalState();
        syncUploadMonitorFromSnap(snap);
    }

    const selectionAnchors = new WeakMap();
    let dragSelectCtx = null;

    const mailCodeCache = {};
    const mailCodeLoading = new Set();

    function renderEmailCellHtml(ch) {
        if (!ch.email) return '—';
        const emailHtml = `<span data-tf-copy="${esc(ch.email)}" data-tf-copy-label="Email" title="Click để copy: ${esc(ch.email)}" class="tf-copy-chip inline-block max-w-full truncate whitespace-nowrap align-middle leading-tight text-white">${esc(ch.email)}</span>`;
        if (!ch.has_outlook_oauth) return emailHtml;
        const cached = mailCodeCache[ch.id] || {};
        const code = String(cached.code || ch.last_mail_code || '').trim();
        const info = String(cached.info || ch.last_mail_code_info || '').trim();
        const busy = mailCodeLoading.has(ch.id);
        const actionHtml = busy
            ? `<span class="inline-flex items-center gap-1 px-2 h-[18px] rounded-[4px] bg-sky-900/80 border border-sky-400/50 text-sky-200 text-[10px] font-semibold"><i class="fa-solid fa-spinner fa-spin text-[9px]"></i>Đang đọc…</span>`
            : `<button type="button" data-tf-mail-code="${esc(ch.id)}" onclick="event.stopPropagation()" title="${esc(info || 'Bấm để đọc mã code mới nhất từ hòm thư OAuth2')}" class="inline-flex items-center justify-center px-2 h-[18px] rounded-[4px] bg-[#0284c7] hover:bg-[#0ea5e9] text-white text-[10px] font-bold cursor-pointer leading-none transition">Lấy code</button>`;
        const codeHtml = code
            ? `<button type="button" data-tf-copy="${esc(code)}" data-tf-copy-label="Mã code" onclick="event.stopPropagation()" title="Bấm để sao chép mã${info ? '\n' + esc(info) : ''}" class="tf-copy-chip relative top-px inline-flex items-center h-[18px] px-1.5 rounded-[4px] border border-emerald-400/60 bg-[#0b3a2c] hover:bg-emerald-900 text-[11px] font-mono font-extrabold text-[#fde047] leading-none cursor-pointer">${esc(code)}</button>`
            : '';
        const inboxBtn = `<button type="button" data-tf-mail-inbox="${esc(ch.id)}" onclick="event.stopPropagation()" title="Xem toàn bộ hòm thư (Inbox &amp; Junk)" class="relative top-px inline-flex items-center justify-center w-[20px] h-[18px] rounded-[4px] bg-[#1e293b] hover:bg-[#334155] border border-sky-400/45 text-sky-300 text-[10px] cursor-pointer leading-none transition"><i class="fa-solid fa-envelopes-bulk text-[9px]"></i></button>`;
        return `<div class="inline-flex flex-col items-center max-w-full leading-tight">${emailHtml}<div class="mt-0.5 inline-flex items-center justify-center gap-1 max-w-full">${actionHtml}${codeHtml}${inboxBtn}</div></div>`;
    }

    async function handleFetchMailCode(cid) {
        if (!cid || mailCodeLoading.has(cid)) return;
        mailCodeLoading.add(cid);
        renderAll();
        try {
            const res = await apiCmd('fetch_mail_code', { channel_id: cid }, 45);
            const code = String(res?.code || '').trim();
            const info = String(res?.info || '').trim();
            mailCodeCache[cid] = { code, info };
            const localCh = (latestState?.snapshot?.channels || []).find((c) => c.id === cid);
            if (localCh) {
                localCh.last_mail_code = code;
                localCh.last_mail_code_info = info;
            }
            if (code) {
                toast(`📩 Đã lấy code: ${code} (click vào mã để copy)`, 'success');
            } else {
                toast(info || 'Chưa thấy mã code mới trong hòm thư.', 'warn');
            }
        } catch (err) {
            const message = /user is authenticated but not connected/i.test(err.message)
                ? 'Outlook đã xác thực OAuth2 nhưng từ chối mở hộp thư qua IMAP. Kiểm tra IMAP trong cài đặt Outlook và email đã cấp OAuth2.'
                : err.message;
            toast(`Lỗi đọc code mail: ${message}`, 'error');
        } finally {
            mailCodeLoading.delete(cid);
            renderAll();
        }
    }

    async function handleOpenMailInbox(cid) {
        if (!cid) return;
        const ch = (latestState?.snapshot?.channels || []).find((c) => c.id === cid);
        try {
            const res = await withOverlay('Đang đọc hòm thư OAuth2...', ch?.email || '', () => apiCmd('fetch_mail_messages', { channel_id: cid }, 45));
            const msgs = Array.isArray(res?.messages) ? res.messages : [];
            const title = `Hòm thư OAuth2 · ${res?.email || ch?.email || ''}`;
            const bodyHtml = !msgs.length
                ? `<div class="py-10 text-center text-slate-400 text-xs">Hộp thư trống (0 thư trong Inbox &amp; Junk).</div>`
                : `<div class="space-y-2.5 max-h-[65vh] overflow-y-auto custom-scrollbar pr-1">${msgs.map((m) => `
                    <div class="rounded-xl border border-sky-400/30 bg-[#10203d]/90 p-3 space-y-1.5">
                        <div class="flex items-center justify-between gap-2 flex-wrap">
                            <div class="flex items-center gap-2 min-w-0">
                                <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${m.folder === 'Junk' ? 'bg-amber-900/70 text-amber-300' : 'bg-sky-900/70 text-sky-300'}">${esc(m.folder || 'Inbox')}</span>
                                <span class="font-bold text-white text-xs truncate">${esc(m.subject || '(Không tiêu đề)')}</span>
                            </div>
                            <div class="flex items-center gap-2 shrink-0">
                                ${m.code ? `<button type="button" data-tf-copy="${esc(m.code)}" data-tf-copy-label="Mã code" class="tf-copy-chip px-2 py-0.5 rounded bg-emerald-900/80 border border-emerald-400/60 font-mono font-extrabold text-[#fde047] text-xs cursor-pointer">Code: ${esc(m.code)}</button>` : ''}
                                <span class="text-[10.5px] text-slate-400">${esc(m.age || '')}</span>
                            </div>
                        </div>
                        <div class="text-[10.5px] text-sky-300/90 truncate">Từ: ${esc(m.sender || '')}</div>
                        <div class="text-[11px] text-slate-200 whitespace-pre-wrap break-words bg-[#091529]/80 rounded-lg p-2.5 border border-slate-700/60 max-h-44 overflow-y-auto custom-scrollbar select-text">${esc(m.body || '')}</div>
                    </div>
                `).join('')}</div>`;
            const box = byId('tfModalCheckDialogBox');
            if (box) {
                box.className = 'w-full max-w-3xl';
                box.innerHTML = `
                    <div class="rounded-2xl border border-sky-400/50 bg-[#0d1930] shadow-2xl overflow-hidden text-slate-100">
                        <div class="px-4 py-3 border-b border-sky-400/35 flex items-center justify-between gap-2" style="background:linear-gradient(90deg,#183a63,#2a2c6b,#452763);">
                            <div class="flex items-center gap-2 font-extrabold text-sm text-white truncate"><i class="fa-solid fa-envelope-open-text text-sky-300"></i><span class="truncate">${esc(title)}</span></div>
                            <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-white/10 hover:bg-rose-600 text-white font-bold">×</button>
                        </div>
                        <div class="p-4">${bodyHtml}</div>
                        <div class="px-4 py-2.5 border-t border-slate-700/70 flex justify-end gap-2 bg-[#0b1528]">
                            <button type="button" id="tfMailInboxRefreshBtn" class="px-4 py-1.5 rounded-lg bg-[#0284c7] hover:bg-[#0ea5e9] text-white font-bold text-xs">🔄 Tải lại thư</button>
                            <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs">Đóng</button>
                        </div>
                    </div>
                `;
                wireCopyChips(box);
                byId('tfMailInboxRefreshBtn').onclick = () => handleOpenMailInbox(cid);
                byId('tfModalCheckResult').classList.remove('hidden');
            }
        } catch (err) {
            toast(`Lỗi đọc hòm thư: ${err.message}`, 'error');
        }
    }

    function wireMailCodeActions(container) {
        if (!container) return;
        container.querySelectorAll('[data-tf-mail-code]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                handleFetchMailCode(btn.getAttribute('data-tf-mail-code'));
            });
        });
        container.querySelectorAll('[data-tf-mail-inbox]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                handleOpenMailInbox(btn.getAttribute('data-tf-mail-inbox'));
            });
        });
    }

    function copyQuick(text, label = 'Nội dung') {
        const val = String(text || '').trim();
        if (!val || val === '—') return;
        const done = () => toast(`📋 Đã copy ${label}: ${val}`, 'success');
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(val).then(done).catch(() => {
                const ta = document.createElement('textarea');
                ta.value = val;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                try { document.execCommand('copy'); } catch (_) {}
                ta.remove();
                done();
            });
        } else {
            const ta = document.createElement('textarea');
            ta.value = val;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); } catch (_) {}
            ta.remove();
            done();
        }
    }

    function syncSelectedRowsVisual(tbody, rowAttr) {
        if (tbody) {
            tbody.querySelectorAll(`tr[${rowAttr}]`).forEach((tr) => {
                const id = tr.getAttribute(rowAttr);
                tr.classList.toggle('tf-row-selected', selectedChannelIds.has(id));
            });
        }
        const info = byId('tfDashSelectedInfo');
        if (info) {
            if (selectedChannelIds.size > 0) {
                info.textContent = `Đã chọn ${selectedChannelIds.size} kênh`;
                info.classList.remove('hidden');
            } else {
                info.classList.add('hidden');
            }
        }
    }

    let bulkDoubleClick = null;
    let singleRowSelectionTimer;
    document.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || !selectedChannelIds.size) return;
        const target = event.target;
        if (target.closest?.('tr[data-tf-row], tr[data-tf-stats-row], tr[data-tf-yt-row], #tfDashSelAllTh, #tfStatsSelAllTh, #tfYtSelectAll, #tfCustomDropdownMenu, #tfUtilitiesMenu, .tf-channel-menu, [id^="tfModal"]')) return;
        const workspace = byId('tiktokUploaderWorkspace');
        if (workspace?.contains(target) && target.closest('button, input, select, textarea, label, a, summary')) return;
        bulkDoubleClick = null;
        clearTimeout(singleRowSelectionTimer);
        selectedChannelIds.clear();
        ['tfDashTbody', 'tfStatsTbody', 'tfYtTbody'].forEach((id) => selectionAnchors.delete(byId(id)));
        workspace?.querySelectorAll('tr.tf-row-selected').forEach((row) => row.classList.remove('tf-row-selected'));
        syncSelectedRowsVisual();
    }, true);

    window.addEventListener('mouseup', () => {
        if (!dragSelectCtx) return;
        const ctx = dragSelectCtx;
        dragSelectCtx = null;
        if (ctx.moved) {
            bulkDoubleClick = null;
            return;
        }
        if (ctx.mode === 'range' && bulkDoubleClick && ctx.clickCount === 1) {
            const pending = bulkDoubleClick;
            singleRowSelectionTimer = setTimeout(() => {
                if (bulkDoubleClick !== pending) return;
                bulkDoubleClick = null;
                selectedChannelIds = new Set([pending.cid]);
                syncSelectedRowsVisual(byId(pending.tbody.id) || pending.tbody, ctx.rowAttr);
            }, 300);
        }
    });

    function wireCopyChips(rootEl) {
        if (!rootEl) return;
        rootEl.querySelectorAll('[data-tf-copy]').forEach((el) => {
            el.onmousedown = (e) => {
                if (!el.matches('[data-tf-copy-label="User"], [data-tf-copy-label="Tên kênh"]')) e.stopPropagation();
            };
            el.ondblclick = (e) => {
                if (!el.matches('[data-tf-copy-label="User"], [data-tf-copy-label="Tên kênh"]')) e.stopPropagation();
            };
            el.onclick = (e) => {
                e.stopPropagation();
                copyQuick(el.getAttribute('data-tf-copy'), el.getAttribute('data-tf-copy-label') || 'Nội dung');
            };
        });
    }

    let channelContextPanels;

    function closeChannelContextMenu() {
        channelContextPanels?.forEach((panel) => { panel.hidden = true; });
    }

    function openChannelContextMenu(event, row) {
        const snap = latestState?.snapshot;
        const channelId = row.getAttribute('data-tf-row') || row.getAttribute('data-tf-stats-row');
        const channel = snap?.channels?.find((ch) => ch.id === channelId);
        if (!channel) return;
        event.preventDefault();
        closeFloatingMenus();
        if (!selectedChannelIds.has(channelId)) {
            selectedChannelIds.clear();
            selectedChannelIds.add(channelId);
            const rowAttr = row.hasAttribute('data-tf-row') ? 'data-tf-row' : 'data-tf-stats-row';
            selectionAnchors.set(row.parentElement, channelId);
            syncSelectedRowsVisual(row.parentElement, rowAttr);
        }
        const targets = [channel, ...snap.channels.filter((ch) => ch.id !== channelId && selectedChannelIds.has(ch.id))];
        const ids = targets.map((ch) => ch.id);
        const single = ids.length === 1;
        const ownLabel = channel.username || channel.email;
        const targetLabel = single ? ownLabel : `${ids.length} kênh đã chọn`;
        const hasCookie = Boolean(channel.has_cookie);
        const item = (icon, label, run, disabled = false) => ({ icon, label, run, disabled });
        const submenu = (icon, label, items, disabled = false) => ({ icon, label, items, disabled });
        const saveSettings = (fields) => updateMany('save_channel', (ch) => ({ id: ch.id, username: ch.username, email: ch.email, ...fields }));
        const updateMany = async (action, payloadFor, waitSec) => {
            const outcomes = await Promise.allSettled(targets.map((ch) => apiCmd(action, payloadFor(ch), waitSec)));
            const failed = outcomes.find((r) => r.status === 'rejected');
            await refreshState(false);
            if (failed) throw new Error(`Đã cập nhật ${outcomes.filter((r) => r.status === 'fulfilled').length}/${ids.length} kênh. ${failed.reason.message}`);
            toast(`Đã cập nhật ${ids.length} kênh.`, 'success');
        };
        const utility = (icon, label, kind) => item(icon, label, () => handleUtilityClick(kind, label, [channelId]), !hasCookie);
        const shared = (field, value) => targets.every((ch) => String(ch[field] ?? '') === String(value));
        const assignProxy = async (proxyId) => {
            if (proxyId && !shared('proxy_id', proxyId)) {
                await apiCmd('assign_proxy_bulk', { channel_ids: ids, proxy_id: proxyId });
                toast(`Đã gán proxy cho ${ids.length} kênh.`, 'success');
                await refreshState(false);
            } else {
                await updateMany('set_channel_route', (ch) => ({ channel_id: ch.id, pia_region: 'none', proxy_id: '', raw_proxy: '' }));
            }
        };
        const videoPrivacy = async (code, label, lowView = false) => {
            const raw = lowView ? window.prompt('Ẩn các video có lượt xem thấp hơn bao nhiêu?', '100') : null;
            if (lowView && raw === null) return;
            if (lowView && (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(Number(raw)))) throw new Error('Nhập số lượt xem hợp lệ.');
            if (!window.confirm(`${label} cho ${ownLabel}?`)) return;
            const params = { channel_id: channelId, action_code: code };
            if (lowView) params.max_views = Number(raw);
            const result = await withOverlay('Đang cập nhật quyền riêng tư video…', ownLabel, () => apiCmd('post_full_channel', params, 180));
            const changed = result.ok_ids?.length || 0;
            toast(`Đã cập nhật ${changed}/${result.total || 0} video.`, result.failed?.length ? 'warn' : 'success');
        };
        const accountPrivacy = async (isPrivate) => {
            const label = isPrivate ? 'Riêng tư' : 'Công khai';
            if (!window.confirm(`Chuyển tài khoản ${ownLabel} sang ${label}?`)) return;
            await withOverlay('Đang cập nhật quyền riêng tư tài khoản…', ownLabel, () => apiCmd('set_account_privacy', { channel_id: channelId, is_private: isPrivate }, 120));
            toast(`Đã chuyển tài khoản sang ${label}.`, 'success');
            await refreshState(false);
        };
        const editSelected = () => single ? openAccountModal(channelId) : openBulkAccountEdit(targets);
        const copyValues = (values, label) => copyQuick([...new Set(values.filter(Boolean))].join('\n'), label);
        const items = [
            item('🛠️', single ? 'Chỉnh sửa kênh' : `Chỉnh sửa ${ids.length} kênh đã chọn`, editSelected),
            item('▶️', single ? 'Mở bảng theo dõi' : `Mở bảng theo dõi (${ids.length} kênh)`, async () => {
                const monitorIds = ids.slice(0, 4);
                await apiCmd('monitor_open', { channel_ids: monitorIds, selected_channel_id: channelId });
                openUploadMonitorModal(channelId, [], monitorIds);
                const runningIds = new Set([...(snap.active_upload_ids || []), ...(snap.open_browser_ids || []), ...(snap.queued_upload_ids || [])]);
                const unopened = monitorIds.filter((id) => !runningIds.has(id));
                if (!unopened.length) return;
                showMonitorBrowserFeedback('Đang mở Orbita 146 trong bảng theo dõi…');
                const outcomes = await Promise.allSettled(unopened.map((id) => apiCmd('open_browser', { channel_id: id, monitor_only: true }, 45)));
                const failed = outcomes.find((result) => result.status === 'rejected');
                if (failed) showMonitorBrowserFeedback(failed.reason.message, true);
                await refreshState(true);
            }),
            submenu('🪪', 'TikTok Manager', [
                item('📌', 'Check Post', () => openCheckPostModal(channelId), !hasCookie),
                item('🪪', 'Check User / Đổi tên', () => openCheckUserModal(channelId), !hasCookie),
                utility('📊', 'Nguồn Traffic', 'traffic'),
                utility('💵', 'Mức payout tối thiểu', 'payout_threshold'),
                utility('💳', 'Lịch sử GD & Payout', 'transactions'),
                utility('🪪', 'Tạo Link KYC', 'kyc_link'),
                item('🛡️', 'VPCS 2 · ĐK thưởng', () => renderVpcs2Modal(channelId), !hasCookie),
                utility('🔍', 'Xem / Kháng vi phạm', 'appeal'),
                utility('🚀', 'Gửi duyệt BKT (Apply CRP)', 'apply_crp'),
                utility('🚪', 'Thoát quỹ BKT (Opt-out)', 'opt_out_crp'),
            ]),
            item('🖊️', 'Xem/Kháng vi phạm', () => renderAppealModal(channelId), !single || !hasCookie || !(channel.stats?.violations || channel.monetize?.has_violation)),
            item('📱', 'Hồ sơ & Videos', () => openContextChannelProfile(channel), !single),
            item('📋', 'Copy user', () => copyValues(targets.map((ch) => ch.username && '@' + ch.username.replace(/^@+/, '')), 'user'), !targets.some((ch) => ch.username)),
            item('✅', 'Copy profile', () => copyValues(targets.map((ch) => ch.email), 'profile'), !targets.some((ch) => ch.email)),
            item('🔄', single ? 'Đổi profile' : `Đổi profile (${ids.length} kênh)`, async () => {
                if (!window.confirm(`Đổi profile Orbita 146 cho ${targetLabel}? Profile cũ và phiên đăng nhập của nó sẽ bị xóa.`)) return;
                await withOverlay('Đang đổi profile Orbita 146…', targetLabel, () => updateMany('replace_channel_profile', (ch) => ({ channel_id: ch.id }), 120));
            }, !targets.every((ch) => ch.ht_profile_id)),
            submenu('🔐', 'Privacy tài khoản', [
                item('⛔', '15. Chuyển sang Riêng tư', () => accountPrivacy(true)),
                item('✅', '16. Chuyển sang Công khai', () => accountPrivacy(false)),
            ], !single || !channel.ht_profile_id),
            submenu('🔐', 'Privacy video', [
                item('⛔', '10. Tất cả → Chỉ mình tôi', () => videoPrivacy(2, 'Chuyển tất cả video sang Chỉ mình tôi')),
                item('🤝', '11. Tất cả → Bạn bè', () => videoPrivacy(3, 'Chuyển tất cả video sang Bạn bè')),
                item('📉', '12. View thấp → Chỉ mình tôi', () => videoPrivacy(2, 'Chuyển video dưới ngưỡng sang Chỉ mình tôi', true)),
                item('✅', '13. Tất cả → Công khai', () => videoPrivacy(1, 'Chuyển tất cả video sang Công khai')),
            ], !single || !hasCookie),
            submenu('🗂️', 'Phân loại nhóm', [...(snap.groups || []), { id: '', name: 'Chưa phân nhóm' }].map((group) =>
                item(shared('group_id', group.id) ? '✓' : '📁', group.name, async () => {
                    await apiCmd('assign_group', { channel_ids: ids, group_id: group.id });
                    toast(`Đã gán nhóm cho ${ids.length} kênh.`, 'success');
                    await refreshState(false);
                }))),
            submenu('🔀', 'Gán Proxy', [
                item(shared('network_mode', 'direct') ? '✓' : '⛔', 'Không dùng Proxy', () => assignProxy('')),
                ...(snap.proxies || []).map((proxy) => item(shared('proxy_id', proxy.id) ? '✓' : '🌐',
                    `${String(proxy.protocol || 'HTTP').toUpperCase()} · ${proxy.host}:${proxy.port}`, () => assignProxy(proxy.id))),
            ]),
            item('📁', 'Gán folder upload…', () => openAssignFolderModal(ids, single ? channel : null)),
            submenu('✏️', 'Chế độ tiêu đề', [['smart', 'Smart tiêu đề'], ['none', 'Không tiêu đề'], ['txt', 'Lấy từ TXT'], ['file', 'Lấy tiêu đề từ file']].map(([value, label]) =>
                item(shared('title_mode', value) ? '✓' : '', label, () => saveSettings({ title_mode: value })))),
            submenu('🔢', 'Số video đăng', [
                ...[1, 2, 3].map((n) => item(shared('daily_upload_limit', n) ? '✓' : '', `${n} video/ngày`, () => saveSettings({ daily_upload_limit: n }))),
                item('➕', 'Nhập số video riêng', () => {
                    const raw = window.prompt('Nhập số video mỗi ngày (1–100)', String(channel.daily_upload_limit || 3));
                    if (raw === null) return;
                    const n = Number(raw);
                    if (!Number.isInteger(n) || n < 1 || n > 100) throw new Error('Số video phải từ 1 đến 100.');
                    return saveSettings({ daily_upload_limit: n });
                }),
            ]),
            item('🗑️', single ? 'Xóa kênh' : `Xóa ${ids.length} kênh`, async () => {
                if (!window.confirm(`Xóa ${targetLabel} khỏi TikFlow? Profile Orbita 146 và file video trên PC sẽ được giữ lại.`)) return;
                await updateMany('delete_channel', (ch) => ({ channel_id: ch.id }));
                ids.forEach((id) => selectedChannelIds.delete(id));
                syncSelectedRowsVisual(row.parentElement, row.hasAttribute('data-tf-row') ? 'data-tf-row' : 'data-tf-stats-row');
            }),
        ];

        if (!channelContextPanels) {
            channelContextPanels = [0, 1].map(() => {
                const panel = document.createElement('div');
                panel.className = 'tf-channel-menu';
                panel.setAttribute('role', 'menu');
                panel.hidden = true;
                document.body.append(panel);
                return panel;
            });
        }
        const [main, sub] = channelContextPanels;
        sub.hidden = true;
        function position(panel, left, top) {
            panel.hidden = false;
            panel.style.left = `${Math.max(8, Math.min(left, window.innerWidth - panel.offsetWidth - 8))}px`;
            panel.style.top = `${Math.max(8, Math.min(top, window.innerHeight - panel.offsetHeight - 8))}px`;
        }
        function renderMenu(panel, entries) {
            panel.replaceChildren(...entries.map((entry) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.setAttribute('role', 'menuitem');
                button.disabled = entry.disabled || false;
                const icon = document.createElement('span');
                icon.className = 'tf-channel-menu-icon';
                icon.setAttribute('aria-hidden', 'true');
                icon.textContent = entry.icon;
                const label = document.createElement('span');
                label.textContent = entry.label;
                button.append(icon, label);
                const showSubmenu = (focus = false) => {
                    for (const opener of main.querySelectorAll('[aria-expanded]')) opener.setAttribute('aria-expanded', 'false');
                    if (!entry.items || button.disabled) { sub.hidden = true; return; }
                    button.setAttribute('aria-expanded', 'true');
                    renderMenu(sub, entry.items);
                    const rect = button.getBoundingClientRect();
                    const parentRect = main.getBoundingClientRect();
                    sub.hidden = false;
                    const right = parentRect.right - 3;
                    position(sub, right + sub.offsetWidth <= innerWidth - 8 ? right : parentRect.left - sub.offsetWidth + 3, rect.top - 4);
                    if (focus) sub.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
                };
                if (entry.items) {
                    const arrow = document.createElement('span');
                    arrow.textContent = '▸';
                    arrow.className = 'tf-channel-menu-arrow';
                    arrow.setAttribute('aria-hidden', 'true');
                    button.append(arrow);
                    button.setAttribute('aria-haspopup', 'menu');
                    button.setAttribute('aria-expanded', 'false');
                    button.onclick = () => showSubmenu(true);
                    button.onkeydown = (e) => {
                        if (e.key === 'ArrowRight') { e.preventDefault(); showSubmenu(true); }
                    };
                } else {
                    button.onclick = async () => {
                        closeChannelContextMenu();
                        try { await entry.run(); } catch (error) { toast(error.message, 'error'); }
                    };
                }
                if (panel === main) button.onpointerenter = () => showSubmenu();
                return button;
            }));
        }
        renderMenu(main, items);
        position(main, event.clientX, event.clientY);
        main.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
    }

    function openContextChannelProfile(channel) {
        const stats = channel.stats || {};
        showDesktopModal('max-w-sm', `
            <div class="rounded-2xl border border-indigo-400/60 bg-[#192344] p-5 text-center text-white">
                <div class="flex justify-center">${avatarHtml(channel, 0)}</div>
                <h3 class="mt-2 text-lg font-bold text-amber-300">${esc(channel.display_name || channel.username)}</h3>
                <p class="text-sm text-sky-300">${esc(channel.username)}</p>
                <div class="grid grid-cols-3 gap-2 py-4 text-xs">
                    <div><b>${stats.scanned ? fmtNum(stats.followers) : '—'}</b><div>Follow</div></div>
                    <div><b>${stats.scanned ? fmtNum(stats.total_likes) : '—'}</b><div>Thích</div></div>
                    <div><b>${stats.scanned ? fmtNum(stats.total_videos) : '—'}</b><div>Video</div></div>
                </div>
                <div class="flex flex-wrap justify-center gap-2">
                    <button type="button" id="tfContextProfileUser" class="tf-btn bg-sky-700">Hồ sơ</button>
                    <button type="button" id="tfContextProfileVideos" class="tf-btn bg-indigo-700">Videos</button>
                    <button type="button" id="tfContextProfileClose" class="tf-btn bg-slate-700">Đóng</button>
                </div>
            </div>`);
        byId('tfContextProfileUser').onclick = () => openCheckUserModal(channel.id).catch((error) => toast(error.message, 'error'));
        byId('tfContextProfileVideos').onclick = () => openCheckPostModal(channel.id).catch((error) => toast(error.message, 'error'));
        byId('tfContextProfileClose').onclick = closeDesktopModal;
    }

    document.addEventListener('contextmenu', (event) => {
        if (event.target.closest('input, textarea, select, [contenteditable]')) return;
        const row = event.target.closest('#tfDashTbody tr[data-tf-row], #tfStatsTbody tr[data-tf-stats-row]');
        if (row) openChannelContextMenu(event, row);
    });
    document.addEventListener('pointerdown', (event) => {
        if (!event.target.closest('.tf-channel-menu')) closeChannelContextMenu();
    }, true);
    document.addEventListener('keydown', (event) => {
        const panel = event.target.closest('.tf-channel-menu');
        if (!panel) return;
        if (event.key === 'Escape') closeChannelContextMenu();
        if (event.key === 'ArrowLeft' && panel === channelContextPanels?.[1]) {
            event.preventDefault();
            panel.hidden = true;
            const opener = channelContextPanels[0].querySelector('[aria-expanded="true"]');
            opener?.setAttribute('aria-expanded', 'false');
            opener?.focus({ preventScroll: true });
        }
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        const buttons = [...panel.querySelectorAll('button:not(:disabled)')];
        const offset = event.key === 'ArrowDown' ? 1 : -1;
        buttons[(buttons.indexOf(event.target) + offset + buttons.length) % buttons.length]?.focus({ preventScroll: true });
    });
    window.addEventListener('resize', closeChannelContextMenu);
    window.addEventListener('scroll', (event) => {
        if (!event.target.closest?.('.tf-channel-menu')) closeChannelContextMenu();
    }, true);

    document.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        const activeInput = document.activeElement;
        if (activeInput?.matches('input[data-tf-folder-input], input[data-tf-yt-url]') && activeInput !== event.target) {
            activeInput.blur();
        }
    }, true);

    function wireMultiSelectRows(tbody, rowAttr, orderedIds) {
        if (!tbody) return;
        const trs = Array.from(tbody.querySelectorAll(`tr[${rowAttr}]`));
        trs.forEach((tr, idx) => {
            const cid = tr.getAttribute(rowAttr);
            tr.onmousedown = (e) => {
                if (e.button !== 0) return;
                if (e.target.closest('input, button, a, label, select, [data-tf-copy]:not([data-tf-copy-label="User"], [data-tf-copy-label="Tên kênh"])')) return;
                e.preventDefault();
                clearTimeout(singleRowSelectionTimer);
                const lastSelectedRowIdx = orderedIds.indexOf(selectionAnchors.get(tbody));
                if (e.shiftKey || e.ctrlKey || e.metaKey) bulkDoubleClick = null;
                if (e.shiftKey && lastSelectedRowIdx >= 0) {
                    const lo = Math.min(lastSelectedRowIdx, idx);
                    const hi = Math.max(lastSelectedRowIdx, idx);
                    if (!e.ctrlKey && !e.metaKey) selectedChannelIds.clear();
                    for (let k = lo; k <= hi; k++) {
                        if (orderedIds[k]) selectedChannelIds.add(orderedIds[k]);
                    }
                    syncSelectedRowsVisual(tbody, rowAttr);
                    return;
                }
                if (e.ctrlKey || e.metaKey) {
                    const adding = !selectedChannelIds.has(cid);
                    if (adding) selectedChannelIds.add(cid);
                    else selectedChannelIds.delete(cid);
                    selectionAnchors.set(tbody, cid);
                    dragSelectCtx = {
                        tbody, rowAttr, orderedIds,
                        mode: adding ? 'add' : 'remove',
                        startIdx: idx,
                        baseSet: new Set(selectedChannelIds),
                        moved: false,
                    };
                    syncSelectedRowsVisual(tbody, rowAttr);
                    return;
                }
                if (e.detail !== 2 || bulkDoubleClick?.cid !== cid || bulkDoubleClick?.tbody !== tbody) {
                    const ids = rowAttr !== 'data-tf-yt-row' && selectedChannelIds.has(cid)
                        ? orderedIds.filter((id) => selectedChannelIds.has(id)) : [];
                    bulkDoubleClick = ids.length > 1 ? { cid, tbody, ids } : null;
                }
                selectionAnchors.set(tbody, cid);
                if (!bulkDoubleClick) {
                    selectedChannelIds.clear();
                    selectedChannelIds.add(cid);
                }
                dragSelectCtx = {
                    tbody, rowAttr, orderedIds,
                    mode: 'range',
                    clickCount: e.detail,
                    startIdx: idx,
                    baseSet: new Set(),
                    moved: false,
                };
                syncSelectedRowsVisual(tbody, rowAttr);
            };
            tr.onmouseenter = () => {
                if (!dragSelectCtx || dragSelectCtx.tbody !== tbody) return;
                dragSelectCtx.moved = true;
                const lo = Math.min(dragSelectCtx.startIdx, idx);
                const hi = Math.max(dragSelectCtx.startIdx, idx);
                if (dragSelectCtx.mode === 'range') {
                    selectedChannelIds.clear();
                    for (let k = lo; k <= hi; k++) {
                        if (dragSelectCtx.orderedIds[k]) selectedChannelIds.add(dragSelectCtx.orderedIds[k]);
                    }
                } else if (dragSelectCtx.mode === 'add') {
                    selectedChannelIds = new Set(dragSelectCtx.baseSet);
                    for (let k = lo; k <= hi; k++) {
                        if (dragSelectCtx.orderedIds[k]) selectedChannelIds.add(dragSelectCtx.orderedIds[k]);
                    }
                } else if (dragSelectCtx.mode === 'remove') {
                    selectedChannelIds = new Set(dragSelectCtx.baseSet);
                    for (let k = lo; k <= hi; k++) {
                        if (dragSelectCtx.orderedIds[k]) selectedChannelIds.delete(dragSelectCtx.orderedIds[k]);
                    }
                }
                syncSelectedRowsVisual(tbody, rowAttr);
            };
            tr.ondblclick = (e) => {
                if (e.target.closest('input, button, a, label, select, [data-tf-copy]:not([data-tf-copy-label="User"], [data-tf-copy-label="Tên kênh"])')) return;
                const bulk = bulkDoubleClick;
                bulkDoubleClick = null;
                clearTimeout(singleRowSelectionTimer);
                if (bulk?.cid === cid && bulk.tbody === tbody) {
                    const selected = new Set(bulk.ids);
                    const targets = (latestState?.snapshot?.channels || []).filter((ch) => selected.has(ch.id));
                    if (targets.length > 1) {
                        return openBulkAccountEdit(targets);
                    }
                }
                openAccountModal(cid);
            };
        });
    }

    ['tfDashSelAllTh', 'tfStatsSelAllTh'].forEach((thId) => {
        byId(thId)?.addEventListener('click', () => {
            const snap = latestState?.snapshot;
            if (!snap) return;
            const visible = filteredChannels(snap);
            if (!visible.length) return;
            const allSelected = visible.every((c) => selectedChannelIds.has(c.id));
            if (allSelected) visible.forEach((c) => selectedChannelIds.delete(c.id));
            else visible.forEach((c) => selectedChannelIds.add(c.id));
            renderAll();
        });
    });

    function renderDashboardTable(snap, rows) {
        const tbody = byId('tfDashTbody');
        if (!tbody) return;
        // Never interrupt user while dragging selection or typing/pasting a folder path!
        if (dragSelectCtx && dragSelectCtx.tbody === tbody) return;
        if (document.activeElement && tbody.contains(document.activeElement) && document.activeElement.hasAttribute('data-tf-folder-input')) {
            return;
        }
        if (!rows.length) {
            tbody.innerHTML = `<tr><td colspan="14" class="p-8 text-center text-slate-400">Không có tài khoản nào trong nhóm này.</td></tr>`;
            return;
        }
        const regions = snap.pia_regions || [];
        const tableAgentId = latestState?.selected_agent_id;
        const openBrowserIds = new Set(snap.open_browser_ids || []);
        const maxFolderCh = Math.max(32, ...rows.map((x) => String(x.folder || '').length)) + 2;
        tbody.innerHTML = rows.map((ch, i) => {
            const rt = ch.runtime || {};
            const st = rt.status || 'idle';
            const running = ['uploading', 'queued', 'rendering', 'queued_render', 'stopping'].includes(st);
            const isBrowserOpen = openBrowserIds.has(ch.id);
            const selected = selectedChannelIds.has(ch.id);
            const s = ch.stats || {};
            const upToday = Number(ch.uploaded_today || 0);
            const limit = Number(ch.daily_upload_limit || 3);
            const doneToday = upToday >= limit;

            let statusPill = ch.login_completed || ch.has_cookie
                ? `<span class="px-2.5 py-1 rounded-md bg-[#123624] border border-emerald-500/50 text-emerald-300 font-bold text-[10.5px] whitespace-nowrap">Đã đăng nhập</span>`
                : `<span class="px-2.5 py-1 rounded-md bg-[#2a2217] border border-amber-500/50 text-amber-300 font-bold text-[10.5px] whitespace-nowrap">Chưa đăng nhập</span>`;
            const login = snap.auto_login;
            const isLoggingIn = login?.running && (login.active_channel_id === ch.id
                || (!login.active_channel_id && st === 'uploading' && rt.stage === 'Auto Login'));
            if (isLoggingIn || running) {
                const label = { uploading: 'Đang upload', queued: 'Chờ upload', rendering: 'Đang render', queued_render: 'Chờ render', stopping: 'Đang dừng' }[st];
                statusPill = `<span class="px-2.5 py-1 rounded-md bg-cyan-950 border border-cyan-400/70 text-cyan-200 font-bold text-[10.5px] whitespace-nowrap">${isLoggingIn ? 'Đang đăng nhập' : label}</span>`;
            } else if (isBrowserOpen) {
                statusPill = `<span class="px-2.5 py-1 rounded-md bg-[#0f2e3a] border border-cyan-400/60 text-cyan-200 font-bold text-[10.5px] whitespace-nowrap">🌐 Đang mở Chrome</span>`;
            } else if (st === 'error') {
                statusPill = `<span title="${esc(rt.message)}" class="px-2 py-0.5 rounded bg-rose-950 border border-rose-500/60 text-rose-300 font-bold text-[10px] whitespace-nowrap">Lỗi</span>`;
            }

            let routeEdit = channelRouteEdits.get(ch.id);
            if (routeEdit && !routeEdit.saving && (ch.pia_region === routeEdit.region || Date.now() >= routeEdit.expires)) {
                channelRouteEdits.delete(ch.id);
                routeEdit = null;
            }
            const route = routeEdit?.region || ch.pia_region || 'none';
            const routeFlag = regionFlagImg(route, 'w-4 h-3');
            const routeLbl = routeEdit?.saving ? 'Đang lưu…' : (REGION_LABELS[route] || regions.find((r) => r.id === route)?.label || route);
            const piaStatus = rt.pia_prepare_status;
            const piaStatusLabel = { preparing: 'Đang xin IP', ready: 'Đã có IP', waiting: 'PIA chưa cấp IP', deferred: 'Áp dụng lượt sau' }[piaStatus];
            const todayPill = ch.upload_folder_all
                ? `<span class="px-2.5 py-1 rounded-md bg-[#1a274d] border border-blue-400/50 text-blue-200 text-[11px] whitespace-nowrap">Đã đăng ${upToday} · Hết folder</span>`
                : doneToday
                ? `<span class="px-2.5 py-1 rounded-md bg-[#123624] border border-emerald-500/50 text-emerald-300 font-semibold text-[11px] whitespace-nowrap">Đã đăng ${upToday > limit ? `${upToday} · mức ${limit}` : `${upToday}/${limit}`}</span>`
                : `<span class="px-2.5 py-1 rounded-md bg-[#1a274d] border border-blue-400/50 text-blue-200 font-semibold text-[11px] whitespace-nowrap">${upToday > 0 ? 'Đã đăng' : 'Chưa đăng'} ${upToday}/${limit}</span>`;

            return `
                <tr data-tf-row="${esc(ch.id)}" class="cursor-pointer ${selected ? 'tf-row-selected' : ''}">
                    <td class="text-center font-bold text-slate-300">${i + 1}</td>
                    <td class="text-center">${avatarHtml(ch, i)}</td>
                    <td class="text-center">
                        <div class="inline-flex flex-col items-center">
                            <div class="leading-tight whitespace-nowrap">
                                <span data-tf-copy="${esc(ch.display_name || ch.username)}" data-tf-copy-label="Tên kênh" title="Click để copy: ${esc(ch.display_name || ch.username)}" class="tf-copy-chip font-bold text-[#fbbf24] text-[11.5px]">${esc(ch.display_name || ch.username)}</span>
                                <span data-tf-copy="${esc(ch.username)}" data-tf-copy-label="User" title="Click để copy: ${esc(ch.username)}" class="tf-copy-chip text-[10.5px] text-sky-300 ml-0.5">${esc(ch.username)}</span>
                            </div>
                            <input type="text" data-tf-folder-input="${esc(ch.id)}" autocomplete="off" spellcheck="false" value="${esc(ch.folder || '')}" placeholder="Dán đường dẫn folder upload..." onclick="event.stopPropagation()" ondblclick="event.stopPropagation()" style="width:${maxFolderCh}ch;" class="tf-folder-input mt-0.5 text-center" />
                        </div>
                    </td>
                    <td class="text-center text-slate-300 text-[11px] max-w-[175px]">
                        ${renderEmailCellHtml(ch)}
                    </td>
                    <td class="text-center">${statusPill}</td>
                    <td class="text-center" onclick="event.stopPropagation()">
                        <button type="button" data-tf-route-btn="${esc(ch.id)}" data-region="${esc(route)}" ${routeEdit?.saving ? 'disabled' : ''} class="inline-flex items-center justify-between gap-2 rounded-lg bg-[#1d2b57] hover:bg-[#243770] border border-sky-400/50 px-2.5 py-1 text-[11px] font-semibold text-sky-100 transition cursor-pointer min-w-[140px]">
                            <span class="inline-flex items-center gap-1.5 min-w-0">
                                <span data-tf-route-flag="${esc(ch.id)}" class="inline-flex items-center shrink-0">${routeFlag}</span>
                                <span data-tf-route-lbl="${esc(ch.id)}" class="truncate">${esc(routeLbl)}</span>
                            </span>
                            <i class="fa-solid fa-chevron-down text-[9px] text-sky-300 shrink-0"></i>
                        </button>
                        ${piaStatusLabel ? `<div class="mt-1 text-[10px] ${piaStatus === 'ready' ? 'text-emerald-300' : 'text-amber-300'}" title="${esc(rt.pia_prepare_message || '')}">${piaStatusLabel}</div>` : ''}
                    </td>
                    <td class="text-center text-slate-200 font-semibold">${s.scanned ? fmtNum(s.followers) : '—'}</td>
                    <td class="text-center text-slate-200 font-semibold">${s.scanned ? fmtNum(s.views_30d) : '—'}</td>
                    <td class="text-center text-slate-200 font-semibold">${s.scanned ? fmtNum(s.total_views) : '—'}</td>
                    <td class="text-center text-slate-200 font-semibold">${s.scanned ? fmtNum(s.total_likes) : '—'}</td>
                    <td class="text-center text-slate-200 font-semibold">${s.scanned ? fmtNum(s.total_videos) : '—'}</td>
                    <td title="${esc(ch.resolved_upload_folder || (ch.folder_exists && ch.pending_videos === 0 ? 'Kênh chưa có thư mục video được gán' : ''))}" class="text-center font-extrabold ${ch.pending_videos > 0 ? 'text-amber-300' : 'text-slate-400'}">${ch.pending_videos}</td>
                    <td class="text-center">${todayPill}</td>
                    <td class="text-center whitespace-nowrap" onclick="event.stopPropagation()">
                        <div class="tf-row-actions inline-flex items-center gap-1">
                            ${running
                                ? `<button type="button" data-tf-stop="${esc(ch.id)}" title="Dừng upload" class="w-7 h-7 rounded-md bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs flex items-center justify-center">⏹</button>`
                                : `<button type="button" data-tf-play="${esc(ch.id)}" title="Chạy upload kênh này" class="w-7 h-7 rounded-md bg-gradient-to-br from-[#f97316] to-[#ea580c] hover:brightness-110 text-white font-bold text-xs flex items-center justify-center">▶</button>`}
                            ${isBrowserOpen
                                ? `<button type="button" data-tf-close="${esc(ch.id)}" title="Đóng cửa sổ Orbita 146 đang mở" class="h-7 px-2 rounded-md bg-gradient-to-br from-[#059669] to-[#047857] hover:brightness-110 text-white font-extrabold text-[11px]">Đóng</button>`
                                : `<button type="button" data-tf-open="${esc(ch.id)}" title="Mở Orbita 146 của kênh" class="h-7 px-2 rounded-md bg-gradient-to-br from-[#2563eb] to-[#1d4ed8] hover:brightness-110 text-white font-extrabold text-[11px]">Mở</button>`}
                            <button type="button" data-tf-del="${esc(ch.id)}" title="Xóa kênh" class="w-7 h-7 rounded-md bg-gradient-to-br from-[#e11d48] to-[#be123c] hover:brightness-110 text-white font-bold text-xs flex items-center justify-center">🗑</button>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');

        // Wire row interactions (Drag bôi đen + Shift+Click + Ctrl+Click + Copy User/Email)
        wireCopyChips(tbody);
        wireMailCodeActions(tbody);
        wireMultiSelectRows(tbody, 'data-tf-row', rows.map((r) => r.id));
        tbody.querySelectorAll('[data-tf-play]').forEach((b) => {
            b.onclick = () => runStartChannels([b.getAttribute('data-tf-play')]);
        });
        tbody.querySelectorAll('[data-tf-stop]').forEach((b) => {
            b.onclick = async () => {
                try { await apiCmd('stop_channel', { channel_id: b.getAttribute('data-tf-stop') }); toast('Đã dừng kênh.', 'warn'); refreshState(false); }
                catch (e) { toast(e.message, 'error'); }
            };
        });
        tbody.querySelectorAll('[data-tf-open]').forEach((b) => {
            b.onclick = async () => {
                const cid = b.getAttribute('data-tf-open');
                b.disabled = true;
                b.textContent = 'Mở…';
                try {
                    toast('Đang mở cửa sổ Orbita 146 trên máy chủ…', 'info');
                    await apiCmd('open_browser', { channel_id: cid, target_url: 'https://www.tiktok.com/' }, 45);
                    toast('Đã mở Orbita 146!', 'success');
                    await refreshState(false);
                } catch (e) {
                    b.disabled = false;
                    b.textContent = 'Mở';
                    toast(e.message, 'error');
                }
            };
        });
        tbody.querySelectorAll('[data-tf-close]').forEach((b) => {
            b.onclick = async () => {
                const cid = b.getAttribute('data-tf-close');
                b.disabled = true;
                b.textContent = 'Đóng…';
                try {
                    await apiCmd('close_browser', { channel_id: cid }, 25);
                    toast('Đã đóng Orbita 146.', 'info');
                    await refreshState(false);
                } catch (e) {
                    b.disabled = false;
                    b.textContent = 'Đóng';
                    toast(e.message, 'error');
                }
            };
        });
        tbody.querySelectorAll('[data-tf-del]').forEach((b) => {
            b.onclick = async () => {
                const cid = b.getAttribute('data-tf-del');
                if (!confirm('Xóa tài khoản này khỏi danh sách?')) return;
                try { await apiCmd('delete_channel', { channel_id: cid }); selectedChannelIds.delete(cid); toast('Đã xóa kênh.', 'success'); refreshState(false); }
                catch (e) { toast(e.message, 'error'); }
            };
        });
        tbody.querySelectorAll('[data-tf-route-btn]').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                const cid = btn.getAttribute('data-tf-route-btn');
                const selectedRoutes = rows.filter((ch) => selectedChannelIds.has(ch.id)).map((ch) => ch.id);
                const targetIds = selectedRoutes.length > 1 ? selectedRoutes : [cid];
                const curReg = btn.getAttribute('data-region') || 'none';
                const html = regions.map((r) => {
                    const active = r.id === curReg;
                    const lbl = REGION_LABELS[r.id] || r.label;
                    const fl = regionFlagImg(r.id, 'w-4 h-3');
                    return `<button type="button" data-tf-pick-reg="${esc(r.id)}" class="tf-util-item ${active ? 'active' : ''}">${fl}<span>${esc(lbl)}</span></button>`;
                }).join('');
                openCustomDropdown(btn, html, { align: 'center', minWidth: 165, key: 'route:' + cid });
                byId('tfCustomDropdownMenu')?.querySelectorAll('[data-tf-pick-reg]').forEach((opt) => {
                    opt.onclick = async (ev) => {
                        ev.stopPropagation();
                        const newReg = opt.getAttribute('data-tf-pick-reg');
                        closeFloatingMenus();
                        if (!tableAgentId || tableAgentId !== selectedAgentId || tableAgentId !== latestState?.selected_agent_id) {
                            toast('Đã chuyển máy. Hãy chọn lại proxy trên bảng hiện tại.', 'warn');
                            return;
                        }
                        if (targetIds.some((id) => channelRouteEdits.get(id)?.saving)) {
                            toast('Đang lưu server PIA cho các kênh đã chọn.', 'warn');
                            return;
                        }
                        const edits = targetIds.map((id) => {
                            const edit = { region: newReg, saving: true };
                            channelRouteEdits.set(id, edit);
                            return [id, edit];
                        });
                        renderAll();
                        const results = await Promise.allSettled(edits.map(async ([id, edit]) => {
                            try {
                                const result = await apiCmd('set_channel_route', { channel_id: id, pia_region: newReg }, undefined, tableAgentId);
                                edit.saving = false;
                                edit.expires = Date.now() + 15000;
                                return result;
                            } catch (err) {
                                if (channelRouteEdits.get(id) === edit) channelRouteEdits.delete(id);
                                throw err;
                            }
                        }));
                        if (tableAgentId !== selectedAgentId) return;
                        const updated = results.filter((result) => result.status === 'fulfilled').length;
                        const failure = results.find((result) => result.status === 'rejected');
                        if (failure) {
                            toast(`Đã cập nhật ${updated}/${targetIds.length} kênh. ${failure.reason?.message || 'Lỗi khi lưu server PIA.'}`, 'error');
                        } else {
                            const requesting = results.filter((result) => result.value?.pia_prepare_status === 'preparing').length;
                            toast(`Đã lưu vùng PIA cho ${updated} kênh.${requesting ? ` Đang xin IP cho ${requesting} kênh.` : ''}`, 'success');
                        }
                        renderAll();
                        refreshState();
                    };
                });
            };
        });
        tbody.querySelectorAll('[data-tf-folder-input]').forEach((inp) => {
            const cid = inp.getAttribute('data-tf-folder-input');
            const ch = rows.find((x) => x.id === cid);
            if (!ch) return;
            inp.onkeydown = (e) => {
                if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
            };
            inp.onchange = async () => {
                const newPath = inp.value.trim();
                try {
                    await apiCmd('save_channel', { id: ch.id, username: ch.username, folder: newPath });
                    ch.folder = newPath;
                    toast(newPath ? `Đã lưu folder upload: ${newPath}` : 'Đã xóa đường dẫn folder upload.', 'success');
                    refreshState(false);
                } catch (err) { toast(err.message, 'error'); }
            };
        });
    }

    const PAYOUT_SETUP_URL = 'https://www.tiktok.com/reward-onboarding?wallet_type=MONTHLY_EARNING&click_entrance=monthly_earnings_payout_setup';

    function renderStatsTable(snap, rows) {
        const tbody = byId('tfStatsTbody');
        if (!tbody) return;
        if (dragSelectCtx && dragSelectCtx.tbody === tbody) return;
        if (!rows.length) {
            tbody.innerHTML = `<tr><td colspan="17" class="p-8 text-center text-slate-400">Không có kênh nào.</td></tr>`;
            return;
        }
        tbody.innerHTML = rows.map((ch, i) => {
            const s = ch.stats || {};
            const mc = ch.monetize || {};
            const selected = selectedChannelIds.has(ch.id);

            // 1. Trạng thái BKT (1:1 Desktop App)
            const bktText = String(mc.bkt_status || '').trim() || 'Chưa check';
            const bktState = String(mc.bkt_state || '').trim() || (mc.bkt_status ? 'warning' : 'unchecked');
            const bktTip = esc(mc.bkt_tooltip || bktText);
            const bktLinesHtml = esc(bktText).replace(/\n/g, '<br>');
            let statusCellHtml = '';
            if (bktState === 'ready_to_apply') {
                statusCellHtml = `
                    <div class="inline-flex flex-col items-center gap-0.5" title="${bktTip}">
                        <span class="px-2 py-0.5 rounded border border-emerald-500/60 bg-[#0d3324] text-emerald-300 text-[10px] font-bold leading-tight whitespace-nowrap">Đủ điều kiện</span>
                        <button type="button" data-tf-st-apply="${esc(ch.id)}" onclick="event.stopPropagation()" class="px-2.5 py-0.5 rounded bg-gradient-to-r from-emerald-500 to-teal-500 hover:brightness-110 border border-emerald-200/70 text-white text-[10.5px] font-extrabold leading-tight shadow-sm whitespace-nowrap cursor-pointer">Bật kiếm tiền</button>
                    </div>`;
            } else if (bktState === 'ready') {
                statusCellHtml = `<span title="${bktTip}" class="inline-block px-2.5 py-1 rounded-md border border-emerald-500/70 bg-[#0e3826] text-emerald-300 text-[11px] font-bold leading-tight whitespace-nowrap">${bktLinesHtml}</span>`;
            } else if (bktState === 'apply_pending') {
                statusCellHtml = `<span title="${bktTip}" class="inline-block px-2.5 py-1 rounded-md border border-sky-400/70 bg-[#0f2b4a] text-sky-200 text-[11px] font-bold leading-tight">${bktLinesHtml}</span>`;
            } else if (bktState === 'error') {
                statusCellHtml = `<span title="${bktTip}" class="inline-block px-2.5 py-1 rounded-md border border-rose-500/70 bg-[#3c1522] text-rose-300 text-[11px] font-bold leading-tight">${bktLinesHtml}</span>`;
            } else if (bktState === 'warning') {
                statusCellHtml = `<span title="${bktTip}" class="inline-block px-2.5 py-1 rounded-md border border-amber-500/70 bg-[#3d2509] text-amber-200 text-[11px] font-bold leading-tight">${bktLinesHtml}</span>`;
            } else {
                statusCellHtml = `<span title="Chưa có dữ liệu Check BKT" class="inline-block px-2.5 py-1 rounded-md border border-slate-600/70 bg-slate-800/70 text-slate-300 text-[11px] font-semibold leading-tight">Chưa check</span>`;
            }

            // 2. Vi phạm
            let violHtml = '—';
            if (mc.has_violation) {
                violHtml = `
                    <div class="inline-flex flex-col items-center gap-0.5">
                        <span class="text-rose-400 font-bold text-[11px] leading-tight">${esc(mc.violation_text || `${s.violations} gậy`)}</span>
                        <button type="button" data-tf-st-appeal="${esc(ch.id)}" onclick="event.stopPropagation()" class="px-2 py-0.5 rounded bg-rose-700 hover:bg-rose-600 border border-rose-400/60 text-white text-[10px] font-bold leading-tight cursor-pointer">Xem/Kháng</button>
                    </div>`;
            } else if (mc.violation_text && mc.violation_text !== '—') {
                violHtml = `<span class="text-emerald-300 font-semibold">${esc(mc.violation_text)}</span>`;
            } else if (s.scanned) {
                violHtml = s.violations > 0
                    ? `<span class="text-rose-400 font-bold">${s.violations} gậy</span>`
                    : `<span class="text-emerald-300 font-semibold">0</span>`;
            }

            // 3. View 30d
            const savedViews = s.scanned ? Number(s.views_30d || 0) : null;
            const bktViews = mc.views_30d == null ? null : Number(mc.views_30d);
            const v30Val = savedViews ?? bktViews;
            const v30Html = v30Val != null
                ? `<span class="${v30Val >= 100000 ? 'text-emerald-300 font-bold' : 'text-slate-100 font-semibold'}" title="${fmtNum(v30Val)} / 100,000 view 30 ngày">${fmtNum(v30Val)}</span>`
                : '—';

            // 4. $Earned / $Balance / RPM
            const earnedText = mc.earned_text || '—';
            const earnedCls = (mc.earned != null && Number(mc.earned) > 0) ? 'text-emerald-300 font-bold' : 'text-amber-300 font-semibold';
            const balText = mc.balance_text || '—';
            const balCls = (Number(mc.balance || 0) > 0) ? 'text-emerald-300 font-bold' : 'text-amber-300 font-bold';

            // 5. QG (2 dòng: dòng 1 icon cờ, dòng 2 tên/mã quốc gia)
            const ccCode = String(mc.country || '').trim().toUpperCase();
            const qgHtml = ccCode && ccCode !== '—'
                ? `<div class="inline-flex flex-col items-center justify-center leading-none">
                       <div class="h-4 flex items-center justify-center">${regionFlagImg(ccCode, 'w-5 h-3.5', '')}</div>
                       <div class="text-[11px] font-bold text-slate-200 mt-0.5">${esc(ccCode)}</div>
                   </div>`
                : '—';

            // 6. XMDT (1:1 Desktop: Chưa xác minh + nút Xác minh | Đã xác minh)
            const xmdtRaw = String(mc.xmdt || '').trim();
            const xmdtFlat = xmdtRaw.replace(/\s+/g, ' ').trim();
            let xmdtHtml = '—';
            if (xmdtFlat === 'Chưa xác minh' || xmdtFlat === 'Xác minh không đạt') {
                const identityTip = xmdtFlat === 'Xác minh không đạt'
                    ? 'TikTok chưa chấp nhận hồ sơ xác minh. Bấm Xác minh để xem lại.'
                    : 'Tài khoản chưa xác minh danh tính. Bấm Xác minh để mở trang xác minh của TikTok.';
                xmdtHtml = `
                    <div class="inline-flex flex-col items-center justify-center" style="row-gap:4px!important" title="${esc(identityTip)}">
                        <span class="text-[12px] font-semibold text-rose-400 leading-none whitespace-nowrap">${esc(xmdtFlat)}</span>
                        <button type="button" data-tf-st-payout="${esc(ch.id)}" data-kind="kyc" onclick="event.stopPropagation()" title="Mở trang xác minh danh tính của TikTok" class="px-2.5 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-500 border border-emerald-300/60 text-white text-[10.5px] font-bold leading-tight shadow-sm cursor-pointer whitespace-nowrap">Xác minh</button>
                    </div>`;
            } else if (xmdtFlat.toLowerCase().includes('đã xác minh') || xmdtFlat === 'Đã XM') {
                xmdtHtml = `<span title="TikTok đã xác minh danh tính của tài khoản này." class="text-[12px] font-bold text-emerald-300 whitespace-nowrap">Đã xác minh</span>`;
            } else if (xmdtFlat === 'Đang xác minh') {
                xmdtHtml = `<span title="TikTok đang xem xét hồ sơ xác minh danh tính." class="text-[12px] font-bold text-amber-300 whitespace-nowrap">Đang xác minh</span>`;
            } else if (xmdtFlat && xmdtFlat !== '—') {
                xmdtHtml = `<span class="text-[11px] text-slate-300">${esc(xmdtFlat)}</span>`;
            }

            // 7. Note (multi-line desktop color highlight)
            const noteRaw = String(mc.note || '').trim();
            let noteHtml = '—';
            if (noteRaw && noteRaw !== '—') {
                noteHtml = noteRaw.split('\n').map((ln, idxLn) => {
                    const low = ln.toLowerCase();
                    if (idxLn === 0 && ln.startsWith('Đã gửi BKT')) return `<div class="text-sky-300 font-bold leading-tight">${esc(ln)}</div>`;
                    if (/(vi phạm|violation|bảo mật|security|bất thường|abnormal|nguyên bản|unoriginal|gian lận|fraud|không đủ|not eligible|bị loại|disqualified)/.test(low) || (ln.startsWith('(') && ln.endsWith(')'))) {
                        return `<div class="text-rose-400 font-semibold leading-tight text-[11px]">${esc(ln)}</div>`;
                    }
                    return `<div class="text-slate-200 leading-tight text-[11px]">${esc(ln)}</div>`;
                }).join('');
            }

            // 8. Kháng BKT
            const apRaw = String(mc.appeal_bkt || '').trim();
            let appealHtml = '—';
            if (apRaw === 'Có thể kháng') {
                appealHtml = `<button type="button" data-tf-st-appeal="${esc(ch.id)}" onclick="event.stopPropagation()" class="px-3 py-1 rounded-md bg-gradient-to-r from-orange-500 to-rose-600 hover:brightness-110 border border-rose-300/60 text-white text-[11px] font-bold cursor-pointer">Kháng</button>`;
            } else if (apRaw === 'Chờ kết quả') {
                appealHtml = `<span class="text-amber-300 font-bold text-[11px]">Chờ kết quả</span>`;
            } else if (apRaw === 'Không thể kháng' || apRaw === 'Kháng bị từ chối') {
                appealHtml = `<span class="text-rose-400 font-semibold text-[11px]">${esc(apRaw)}</span>`;
            } else if (apRaw && apRaw !== '—') {
                appealHtml = `<span class="text-slate-300 text-[11px]">${esc(apRaw)}</span>`;
            }

            // 9. Re.Apply
            const reRaw = String(mc.reapply || '').trim();
            let reapplyHtml = '—';
            if (reRaw && reRaw !== '—') {
                if (reRaw.toLowerCase() === 'không') {
                    reapplyHtml = `<span class="text-rose-400 font-semibold text-[11px]">Không</span>`;
                } else {
                    const fmtRe = esc(reRaw).replace(/\n/g, '<br>').replace(/(\(còn\s+)(\d+)(\s+ngày\))/g, '$1<span class="text-amber-300 font-bold">$2</span>$3');
                    reapplyHtml = `<div class="text-[11px] text-slate-100 leading-tight" title="${esc(mc.reapply_tooltip || reRaw)}">${fmtRe}</div>`;
                }
            }

            // 10. Paypal (1:1 Desktop: Chưa thêm + nút Thêm | Đã thêm)
            const ppRaw = String(mc.paypal || '').trim();
            let paypalHtml = '—';
            if (ppRaw === 'Chưa thêm') {
                paypalHtml = `
                    <div class="inline-flex flex-col items-center justify-center" style="row-gap:4px!important" title="Tài khoản chưa liên kết PayPal. Bấm Thêm để thiết lập phương thức nhận tiền.">
                        <span class="text-[12px] font-semibold text-rose-400 leading-none whitespace-nowrap">Chưa thêm</span>
                        <button type="button" data-tf-st-payout="${esc(ch.id)}" data-kind="paypal" onclick="event.stopPropagation()" title="Mở trang liên kết PayPal trên TikTok" class="px-3 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-500 border border-emerald-300/60 text-white text-[10.5px] font-bold leading-tight shadow-sm cursor-pointer whitespace-nowrap">Thêm</button>
                    </div>`;
            } else if (ppRaw === 'Đã thêm') {
                paypalHtml = `
                    <div class="inline-flex flex-col items-center justify-center leading-tight" title="PayPal đã được liên kết với tài khoản TikTok này.">
                        <span class="text-[12px] font-bold text-emerald-300 whitespace-nowrap">Đã thêm</span>
                        ${mc.paypal_identity ? `<span class="text-[9.5px] text-sky-300 truncate max-w-[100px]">${esc(mc.paypal_identity)}</span>` : ''}
                    </div>`;
            } else if (ppRaw && ppRaw !== '—') {
                paypalHtml = `<span class="text-[10.5px] text-sky-300">${esc(ppRaw)}</span>`;
            }

            return `
                <tr data-tf-stats-row="${esc(ch.id)}" class="cursor-pointer ${selected ? 'tf-row-selected' : ''}">
                    <td class="text-center font-bold text-slate-300">${i + 1}</td>
                    <td class="text-center">${avatarHtml(ch, i)}</td>
                    <td class="text-center">
                        <div class="leading-tight"><span data-tf-copy="${esc(ch.display_name || ch.username)}" data-tf-copy-label="Tên kênh" title="Click để copy: ${esc(ch.display_name || ch.username)}" class="tf-copy-chip font-bold text-amber-300">${esc(ch.display_name || ch.username)}</span></div>
                        <div class="leading-tight"><span data-tf-copy="${esc(ch.username)}" data-tf-copy-label="User" title="Click để copy: ${esc(ch.username)}" class="tf-copy-chip text-[10px] text-sky-300">${esc(ch.username)}</span></div>
                    </td>
                    <td class="text-center text-[10.5px] text-slate-300 max-w-[165px]">
                        ${renderEmailCellHtml(ch)}
                    </td>
                    <td class="text-center">${statusCellHtml}</td>
                    <td class="text-center font-semibold">${s.scanned ? fmtNum(s.followers) : '—'}</td>
                    <td class="text-center">${violHtml}</td>
                    <td class="text-center min-w-[96px] px-2">${v30Html}</td>
                    <td class="text-center ${earnedCls}">${esc(earnedText)}</td>
                    <td class="text-center ${balCls}">${esc(balText)}</td>
                    <td class="text-center text-slate-200">${esc(mc.rpm || '—')}</td>
                    <td class="text-center">${qgHtml}</td>
                    <td class="text-center">${xmdtHtml}</td>
                    <td class="text-center">${noteHtml}</td>
                    <td class="text-center max-w-[80px] break-words">${appealHtml}</td>
                    <td class="text-center">${reapplyHtml}</td>
                    <td class="text-center">${paypalHtml}</td>
                </tr>
            `;
        }).join('');
        wireCopyChips(tbody);
        wireMailCodeActions(tbody);
        wireMultiSelectRows(tbody, 'data-tf-stats-row', rows.map((r) => r.id));

        // Wire 1:1 Desktop Action Buttons (Xác minh / Thêm Paypal / Bật kiếm tiền / Kháng)
        tbody.querySelectorAll('[data-tf-st-payout]').forEach((btn) => {
            btn.onmousedown = (e) => e.stopPropagation();
            btn.onclick = async (e) => {
                e.stopPropagation();
                const cid = btn.getAttribute('data-tf-st-payout');
                const kind = btn.getAttribute('data-kind');
                const lbl = kind === 'kyc' ? 'Xác minh danh tính (Payout setup)' : 'Thêm PayPal (Payout setup)';
                try {
                    toast(`Đang mở Orbita 146 tới trang ${lbl}…`, 'info');
                    await apiCmd('open_browser', { channel_id: cid, target_url: PAYOUT_SETUP_URL }, 45);
                    toast(`Đã mở trang ${lbl} trên Orbita 146!`, 'success');
                    refreshState(false);
                } catch (err) { toast(err.message, 'error'); }
            };
        });
        tbody.querySelectorAll('[data-tf-st-apply]').forEach((btn) => {
            btn.onmousedown = (e) => e.stopPropagation();
            btn.onclick = (e) => {
                e.stopPropagation();
                renderApplyCrpModal(btn.getAttribute('data-tf-st-apply')).catch((err) => toast(err.message, 'error'));
            };
        });
        tbody.querySelectorAll('[data-tf-st-appeal]').forEach((btn) => {
            btn.onmousedown = (e) => e.stopPropagation();
            btn.onclick = (e) => {
                e.stopPropagation();
                renderAppealModal(btn.getAttribute('data-tf-st-appeal')).catch((err) => toast(err.message, 'error'));
            };
        });
    }

    function buildYoutubeChannelLogRows(persisted, live, channelId) {
        const rows = [];
        const savedKeys = new Set();
        const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' });
        const key = (time, message) => `${time}|${message.replace(/^\[YouTube\]\s*/i, '').trim()}`;
        const add = (time, stage, message, level = '') => {
            if (!message) return;
            rows.push({ time, level, text: `${time ? `[${time}] ` : ''}${stage ? `[${stage}] ` : ''}${message}` });
        };
        for (const entry of persisted || []) {
            if (!entry) continue;
            if (typeof entry !== 'object') {
                add('', '', String(entry));
                continue;
            }
            const time = String(entry.time || '').replace('T', ' ').slice(0, 19);
            const stage = String(entry.stage || '').trim();
            const message = String(entry.message || '').trim();
            savedKeys.add(key(time, message));
            add(time, stage, message, stage === 'error' ? 'error' : ['completed', 'new_video'].includes(stage) ? 'success' : '');
        }

        let youtubeJob = false;
        const directDownloads = new Map();
        for (const entry of live || []) {
            if (entry.channel_id !== channelId) continue;
            if (entry.folder_upload) { youtubeJob = false; continue; }
            let message = String(entry.message || '').trim();
            const ts = Number(entry.ts || 0);
            const transferred = message.match(/^\[YouTube\] Đã chuyển '(.+)' vào thư mục upload\./i);
            if (transferred && ts > 0) directDownloads.set(transferred[1].toLowerCase(), ts);
            const posted = message.match(/^Đăng thành công:\s+(.+)$/i);
            if (posted && !message.includes('Tải xong → Đăng thành công:')) {
                const file = posted[1].toLowerCase();
                const downloadedAt = directDownloads.get(file);
                if (downloadedAt !== undefined && ts >= downloadedAt) {
                    message += ` · Tải xong → Đăng thành công: ${Math.round(ts - downloadedAt)} giây`;
                    directDownloads.delete(file);
                }
            }
            const youtube = /^\[YouTube\]/i.test(message);
            if (/^\[YouTube\].*(?:Mở sẵn trình duyệt TikTok|Đã nạp |Đưa video .* vào Render|Đã chuyển .* vào thư mục upload)/i.test(message)) youtubeJob = true;
            if (/^Xếp hàng (?:Upload|Render)/i.test(message)) youtubeJob = false;
            const render = /^\[Render\]/i.test(message);
            const upload = /^(?:Đang mở profile Chrome Pro|HT Browser đã chạy|Bắt đầu đăng|Đang (?:đưa|nạp|mở TikTok|chờ|xóa tiêu đề|nhập|điền mô tả)|TikTok đang chuẩn bị video|Chrome đã nhận|Đã (?:để trống tiêu đề|gõ tiêu đề|tối ưu cache|hoàn tất|bấm)|Tiêu đề đã xong|Theo dõi upload|Upload\b|TikTok (?:đã|báo|sẵn sàng)|Đăng thành công|Lỗi đăng|Hoàn tất upload|Đã dừng upload)/i.test(message);
            const finished = /^(?:Hoàn tất upload|Upload lỗi|Đã dừng upload)/i.test(message);
            if (entry.pipeline_stage || youtube || (youtubeJob && (render || upload))) {
                const date = ts > 0 ? dateFormat.format(new Date(ts * 1000)) : '';
                const time = `${date} ${entry.time || ''}`.trim();
                const level = entry.level || '';
                const stage = entry.pipeline_stage || (level === 'error' ? 'error' : render ? 'rendering'
                    : upload ? (finished || /^Đăng thành công/i.test(message) ? 'completed' : 'uploading') : '');
                if (!savedKeys.has(key(time, message))) add(time, stage, message, level);
            }
            if (finished) youtubeJob = false;
        }
        return rows.sort((a, b) => a.time.localeCompare(b.time));
    }

    document.addEventListener('click', (event) => {
        const row = event.target.closest('#tfDashTbody tr[data-tf-row]');
        if (!row || event.target.closest('button, input, select, textarea')) return;
        dashboardLogChannelId = row.getAttribute('data-tf-row');
        if (latestState?.snapshot) renderHiddenFolderLog(latestState.snapshot);
    }, true);

    function collectFolderUploadLogs(snap) {
        const active = new Set([...(snap.active_upload_ids || []), ...(snap.queued_upload_ids || [])]);
        const visible = new Set([...(snap.monitor_active_upload_ids || []), ...(snap.monitor_queued_upload_ids || [])]);
        const canTellVisibleUploads = Array.isArray(snap.monitor_active_upload_ids);
        const batches = new Map();
        const rows = [];
        const start = /^Xếp hàng (?:Upload|Render)\b/i;
        const end = /^(?:Hoàn tất upload|Upload lỗi|Đã dừng upload|Đã gửi lệnh dừng kênh)/i;
        const uploadMessage = /^(?:\[Render\]|Xếp hàng (?:Upload|Render)|Bắt đầu (?:render|đăng)|Render (?:xong|thất bại|hoàn tất)|Đang (?:mở profile|xóa tiêu đề|sửa tiêu đề|điền|gõ|nhập|chuẩn bị|chờ)|(?:Chrome|HT Browser) đã|Đã (?:đăng|xóa|để trống|gõ|nhập|điền|bấm|gửi lệnh dừng kênh|hoàn tất|tối ưu cache)|Tiêu đề|Theo dõi upload|Upload\b|TikTok\b|Đăng thành công|Lỗi đăng|Hoàn tất upload|Đã dừng upload)/i;

        for (const row of snap.logs || []) {
            const id = row.channel_id;
            const text = String(row.message || '');
            if (row.folder_upload) {
                rows.push(row);
                continue;
            }
            if (row.pipeline_stage || /^\[YouTube\]/i.test(text)) {
                batches.delete(id);
                continue;
            }
            if (start.test(text)) batches.set(id, { streamed: false });
            if (!batches.has(id) && active.has(id) && uploadMessage.test(text)) {
                batches.set(id, { streamed: visible.has(id) });
            }
            const batch = batches.get(id);
            if (!batch) continue;
            if (/^HT Browser đã chạy.*stream Live/i.test(text)) batch.streamed = true;
            if (uploadMessage.test(text) || (row.level === 'error' && active.has(id))) rows.push({ ...row, batch });
            if (end.test(text)) batches.delete(id);
        }
        return rows.map((row) => {
            if (!row.batch) return row;
            const currentlyHidden = canTellVisibleUploads && active.has(row.channel_id) && !visible.has(row.channel_id);
            return { ...row, hidden_upload: !row.batch.streamed && (currentlyHidden || !folderMonitorEnabled(snap)) };
        });
    }

    function liveFolderUploadProgress(snap, logs) {
        const active = new Set(snap.active_upload_ids || []);
        const visible = new Set(snap.monitor_active_upload_ids || []);
        const lastFolderRow = new Map(logs.map((row) => [row.channel_id, row]));
        const lastYoutubeRow = new Map((snap.logs || []).filter((row) => row.pipeline_stage || /^\[YouTube\]/i.test(row.message || ''))
            .map((row) => [row.channel_id, row]));
        return (snap.channels || []).flatMap((ch) => {
            const rt = ch.runtime || {};
            const lastFolder = lastFolderRow.get(ch.id);
            const lastYoutube = lastYoutubeRow.get(ch.id);
            const isFolder = rt.folder_upload ?? (lastFolder && (!lastYoutube || lastYoutube.ts < lastFolder.ts));
            if (!active.has(ch.id) || rt.status !== 'uploading' || !isFolder) return [];
            const time = new Date(Number(rt.updated_at || Date.now() / 1000) * 1000).toLocaleTimeString('vi-VN', { hour12: false });
            return (rt.videos || []).filter((v) => v.status === 'uploading' && v.percent
                && lastFolder?.message !== `Upload ${v.name} · ${v.percent}`).map((v) => ({
                channel_id: ch.id, time, level: 'info',
                hidden_upload: rt.hidden_upload ?? lastFolder?.hidden_upload ?? !visible.has(ch.id),
                message: `Upload ${v.name} · ${v.percent}`,
            }));
        });
    }

    function renderHiddenFolderLog(snap) {
        const panel = byId('tfDashHiddenUploadLog');
        const box = byId('tfDashHiddenUploadLogScroll');
        if (!panel || !box) return;
        const channels = snap.channels || [];
        const activeIds = new Set([...(snap.active_upload_ids || []), ...(snap.queued_upload_ids || [])]);
        const folderLogs = collectFolderUploadLogs(snap);
        const hiddenActive = channels.some((ch) => activeIds.has(ch.id) && ch.runtime?.hidden_upload)
            || folderLogs.some((row) => activeIds.has(row.channel_id) && row.hidden_upload);
        const channel = getScopedChannels(snap).find((ch) => ch.id === dashboardLogChannelId);
        const channelId = channel?.id;
        const channelLogs = channelId ? folderLogs.filter((row) => row.channel_id === channelId && row.hidden_upload) : [];
        panel.classList.toggle('hidden', folderMonitorEnabled(snap) && !hiddenActive && !channelLogs.length);
        if (panel.classList.contains('hidden')) return;
        const name = channel?.username || channel?.email || channelId;
        const progress = channelId ? liveFolderUploadProgress(snap, folderLogs)
            .filter((row) => row.channel_id === channelId && row.hidden_upload) : [];
        const logs = [...channelLogs, ...progress].slice(-80);
        box.classList.toggle('tf-log-empty', logs.length === 0);
        const colors = { success: 'text-emerald-300', warn: 'text-amber-300', error: 'text-rose-300' };
        const html = logs.map((row) =>
            `<div title="${esc(row.message)}" class="${colors[row.level] || 'text-slate-200'}"><span class="text-slate-400">[${esc(row.time)}]</span> <span class="text-amber-300">[${esc(name)}]</span> ${esc(row.message)}</div>`
        ).join('') || `<div class="text-slate-400">${channel ? `Chưa có log upload ẩn cho ${esc(name)}.` : 'Chọn một tài khoản để xem log upload ẩn.'}</div>`;
        const switched = box.logChannelId !== channelId;
        if (!switched && box.lastLogHtml === html) return;
        const follow = switched || box.scrollHeight - box.scrollTop - box.clientHeight <= 8;
        box.logChannelId = channelId;
        box.lastLogHtml = html;
        box.innerHTML = html;
        if (follow) box.scrollTop = box.scrollHeight;
    }

    function openChannelLogModal(cid) {
        const snap = latestState?.snapshot || {};
        const ch = (snap.channels || []).find((c) => c.id === cid) || { id: cid, username: cid };
        const formatLogLineHtml = (rawLine, lvlHint = '') => {
            let s = esc(String(rawLine || ''));
            s = s.replace(/(https?:\/\/[^\s<]+)/g, '<span class="text-sky-300 underline">$1</span>');
            s = s.replace(/(\b\d{4}-\d{2}-\d{2}\b)/g, '<span class="text-pink-300">$1</span>');
            s = s.replace(/(\b\d{2}:\d{2}:\d{2}\b)/g, '<span class="text-lime-300 font-semibold">$1</span>');
            s = s.replace(/(@[a-zA-Z0-9._-]+)/g, '<span class="text-amber-300 font-semibold">$1</span>');
            s = s.replace(/\[(error|stopped)\]/gi, '<span class="text-rose-400 font-bold">[$1]</span>');
            s = s.replace(/\[(completed|uploading|success)\]/gi, '<span class="text-emerald-300 font-bold">[$1]</span>');
            s = s.replace(/\[(downloading|rendering|new_video)\]/gi, '<span class="text-amber-300 font-bold">[$1]</span>');
            s = s.replace(/\[(checking|queued|starting)\]/gi, '<span class="text-indigo-300 font-bold">[$1]</span>');
            const lower = String(rawLine || '').toLowerCase();
            let baseCls = 'text-slate-200';
            if (lvlHint === 'error' || lower.includes('[error]') || lower.includes('lỗi')) baseCls = 'text-rose-300';
            else if (lvlHint === 'success' || lower.includes('[completed]') || lower.includes('thành công')) baseCls = 'text-emerald-200';
            else if (lvlHint === 'warn' || lower.includes('[downloading]') || lower.includes('[rendering]')) baseCls = 'text-amber-200';
            return `<div class="${baseCls} leading-relaxed break-words">${s}</div>`;
        };

        let cachedPresetName = '';
        let cachedPresetData = null;
        let lastLogSig = '';
        let isFirstLogRender = true;
        let followLogTail = true;
        let logFrame = 0;
        const pinLogTail = (box) => {
            if (!followLogTail || logFrame) return;
            logFrame = requestAnimationFrame(() => {
                logFrame = 0;
                if (followLogTail && box.isConnected && box.clientHeight) {
                    box.scrollTop = box.scrollHeight;
                }
            });
        };

        const renderPresetCard = (curCh, presetData) => {
            const box = byId('tfChLogPresetCard');
            if (!box) return;
            const presetName = String(curCh.youtube_render_preset || 'Mặc định').trim() || 'Mặc định';
            if (presetName === 'Mặc định') {
                box.innerHTML = `
                    <div class="text-xs font-extrabold text-cyan-300 mb-2">⚙️ Quy trình Mặc định</div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11.5px]">
                        <div class="space-y-1">
                            <div><span class="text-slate-400">Tự tải video YouTube:</span> <b class="${curCh.youtube_auto_download_enabled ? 'text-emerald-300' : 'text-rose-300'}">${curCh.youtube_auto_download_enabled ? 'Bật' : 'Tắt'}</b></div>
                            <div><span class="text-slate-400">Render lại video:</span> <b class="${curCh.youtube_auto_render_enabled ? 'text-amber-300' : 'text-slate-300'}">${curCh.youtube_auto_render_enabled ? 'Bật (Mặc định)' : 'Tắt (giữ nguyên video gốc)'}</b></div>
                        </div>
                        <div class="sm:border-l sm:border-cyan-500/40 sm:pl-3 space-y-1">
                            <div><span class="text-slate-400">Tự động Upload TikTok:</span> <b class="${curCh.youtube_auto_upload_enabled ? 'text-emerald-300' : 'text-rose-300'}">${curCh.youtube_auto_upload_enabled ? 'Bật' : 'Tắt'}</b></div>
                            <div><span class="text-slate-400">Báo Telegram:</span> <b class="${curCh.telegram_notify_enabled ? 'text-sky-300' : 'text-slate-400'}">${curCh.telegram_notify_enabled ? 'Bật' : 'Tắt'}</b></div>
                        </div>
                    </div>
                `;
                return;
            }
            if (!presetData) {
                box.innerHTML = `<div class="text-xs font-extrabold text-cyan-300">⚙️ Chi tiết cấu hình: <span class="text-amber-300">${esc(presetName)}</span></div><div class="text-[11px] text-slate-400 mt-1">⏳ Đang tải thông số preset...</div>`;
                return;
            }
            const d = presetData || {};
            const effs = (d.selected_effects || []).length ? (d.selected_effects || []).join(', ') : 'Không chọn';
            const txts = (d.selected_text_options || []).length ? (d.selected_text_options || []).join(', ') : 'Không chọn';
            const aiTxt = d.gem_highlight
                ? `Gem Highlight (${d.gem_high_mode || 'smart'})`
                : (d.gem_part ? `Gem Part (${d.gem_part_count_mode || 'auto_max12'})`
                    : (d.smart_split_max6 ? 'Chia Part Thông Minh Max 6 Part' : (d.smart_split ? 'Chia Part Thông Minh' : 'Không dùng')));
            box.innerHTML = `
                <div class="text-xs font-extrabold text-cyan-300 mb-2">⚙️ Chi tiết cấu hình: <span class="text-amber-300">${esc(presetName)}</span></div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11.5px]">
                    <div class="space-y-1">
                        <div><span class="text-slate-400">Render / Chất lượng:</span> <span class="text-white font-semibold">${esc(d.render_mode || 'GPU Max (Hybrid)')} · ${esc(d.quality || '1080p FHD')}</span></div>
                        <div><span class="text-slate-400">Mẫu / FPS / Bitrate:</span> <span class="text-cyan-200">${esc(d.preset || 'Small Size')} · ${d.fps ?? 30} fps · ${d.bitrate ?? 6} Mbps</span></div>
                        <div><span class="text-slate-400">Tốc độ / Scale:</span> <span class="text-white">${d.speed ?? 1}x · ${d.scale_pct_val ?? 100}%${d.flip_h ? ' · Lật ngang' : ''}</span></div>
                        <div><span class="text-slate-400">Chế độ lách:</span> <span class="text-amber-300 font-semibold">${esc(d.lach_mode || 'Không dùng')}</span>${d.overlay_name && d.overlay_name !== 'Không dùng' ? ` <span class="text-slate-300">(${esc(d.overlay_name)})</span>` : ''}</div>
                    </div>
                    <div class="sm:border-l sm:border-cyan-500/40 sm:pl-3 space-y-1">
                        <div><span class="text-slate-400">AI / Chia Part:</span> <span class="text-emerald-300 font-semibold">${esc(aiTxt)}</span></div>
                        <div><span class="text-slate-400">Phụ đề tự động:</span> <span class="${d.subtitle_enabled ? 'text-emerald-300 font-semibold' : 'text-slate-400'}">${d.subtitle_enabled ? `Bật (${esc(d.subtitle_engine || 'capcut_stt')})` : 'Tắt'}</span></div>
                        <div class="truncate" title="${esc(effs)}"><span class="text-slate-400">Effect:</span> <span class="text-pink-300">${esc(effs)}</span></div>
                        <div class="truncate" title="${esc(txts)}"><span class="text-slate-400">Lớp Text:</span> <span class="text-sky-300">${esc(txts)}</span></div>
                    </div>
                </div>
            `;
        };

        const renderLogs = async () => {
            const curSnap = latestState?.snapshot || {};
            const curCh = (curSnap.channels || []).find((c) => c.id === cid) || ch;
            const yw = curCh.youtube_watch || {};
            const yt = curCh.youtube_tracking || {};
            const activeWatchIds = new Set(curSnap.youtube_watch_active_ids || []);
            const workerRunning = activeWatchIds.has(cid) || Boolean(yw.running);

            const ys = curSnap.youtube_settings || {};
            const ytProxyLines = String(ys.ytextract_proxy_list || '').split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith('#'));
            let ytNetLabel = 'Mạng máy chủ (Trực tiếp)';
            if (ys.ytextract_proxy_enabled && ytProxyLines.length) {
                ytNetLabel = `Proxy tải YouTube (${ytProxyLines.length} proxy xoay vòng)`;
            } else if (ys.download_use_profile_proxy) {
                ytNetLabel = 'Dùng Proxy / PIA theo từng kênh';
            }

            const piaReg = String(curCh.pia_region || 'none').trim();
            const piaFlag = piaReg && piaReg.toLowerCase() !== 'none'
                ? regionFlagImg(piaReg, 'w-4 h-3 inline-block align-middle mr-1', '')
                : '';
            let tikProxyLabel = 'Trực tiếp (Không Proxy)';
            if (curCh.network_mode === 'pia' || (piaReg && piaReg.toLowerCase() !== 'none')) {
                tikProxyLabel = `${piaFlag}PIA · ${esc(piaReg.toUpperCase())}`;
            } else if (curCh.network_mode === 'proxy' || curCh.proxy_id || curCh.has_proxy) {
                const prx = (curSnap.proxies || []).find((p) => p.id === curCh.proxy_id);
                tikProxyLabel = prx ? `Proxy riêng · ${esc(prx.host)}:${esc(prx.port)}` : 'Proxy riêng';
            }

            const fmts = [];
            if (curCh.youtube_track_long_videos) fmts.push('Video dài');
            if (curCh.youtube_track_shorts) fmts.push('Shorts');
            const fmtLabel = fmts.length ? fmts.join(' + ') : 'Chưa chọn';
            const presetName = String(curCh.youtube_render_preset || 'Mặc định').trim() || 'Mặc định';
            const lastCheckedStr = String(yw.last_checked_at || yt.last_checked_at || '').replace('T', ' ');
            const latestVidTitle = String(yw.latest_video_title || yt.latest_video_title || '').trim();

            const sumBox = byId('tfChLogSummaryCard');
            if (sumBox) {
                sumBox.innerHTML = `
                    <div class="space-y-1 text-[12px] leading-relaxed">
                        <div><span class="text-cyan-300 font-bold">Mạng tải YouTube:</span> <span class="text-white font-semibold">${esc(ytNetLabel)}</span></div>
                        <div><span class="text-cyan-300 font-bold">Proxy TikTok:</span> <span class="text-amber-300 font-semibold">${tikProxyLabel}</span></div>
                        <div><span class="text-cyan-300 font-bold">Nguồn YouTube:</span> <span class="text-sky-300 font-mono break-all">${esc(curCh.youtube_watch_url || 'Chưa dán link YouTube')}</span></div>
                        <div><span class="text-cyan-300 font-bold">Tên kênh:</span> <span class="text-lime-300 font-bold">${esc(yt.source_channel_title || 'Đang xác định...')}</span></div>
                        <div>
                            <span class="text-cyan-300 font-bold">Channel ID:</span> <span class="text-amber-300 font-mono">${esc(yt.source_channel_id || 'Chưa xác định')}</span>
                            <span class="text-slate-400"> · Tự quét: </span><span class="text-white font-semibold">mỗi 3 Giây</span>
                            <span class="text-slate-400"> · Worker: </span><span class="font-extrabold ${workerRunning ? 'text-emerald-300' : 'text-amber-300'}">${workerRunning ? '● ĐANG CHẠY' : 'ĐÃ DỪNG'}</span>
                        </div>
                        <div>
                            <span class="text-cyan-300 font-bold">Preset:</span> <span class="text-pink-300 font-bold">${esc(presetName)}</span>
                            <span class="text-slate-400"> · Định dạng: </span><span class="text-orange-300 font-semibold">${esc(fmtLabel)}</span>
                            <span class="text-slate-400"> · Sắp xếp: </span><span class="text-white">Mới nhất</span>
                            <span class="text-slate-400"> · Đã thấy: </span><span class="text-lime-300 font-bold">${yt.seen_count ?? 0}</span>
                            <span class="text-slate-400"> · Đã xử lý: </span><span class="text-emerald-300 font-bold">${yt.processed_count ?? 0}</span>
                        </div>
                        ${(lastCheckedStr || latestVidTitle) ? `<div>${lastCheckedStr ? `<span class="text-cyan-300 font-bold">Lần quét gần nhất:</span> <span class="text-slate-200 font-mono">${esc(lastCheckedStr)}</span>` : ''}${latestVidTitle ? ` <span class="text-slate-400">· Video mới nhất:</span> <span class="text-amber-200">${esc(latestVidTitle)}</span>` : ''}</div>` : ''}
                        ${(yt.last_error || (yw.stage === 'error' && yw.message)) ? `<div><span class="text-rose-400 font-bold">Lỗi gần nhất:</span> <span class="text-rose-300">${esc(yt.last_error || yw.message)}</span></div>` : ''}
                    </div>
                `;
            }

            if (presetName !== 'Mặc định') {
                if (cachedPresetName !== presetName) {
                    cachedPresetName = presetName;
                    cachedPresetData = null;
                    renderPresetCard(curCh, null);
                    apiCmd('get_preset', { name: presetName }).then((r) => {
                        cachedPresetData = r?.data || {};
                        renderPresetCard(curCh, cachedPresetData);
                    }).catch(() => renderPresetCard(curCh, {}));
                } else {
                    renderPresetCard(curCh, cachedPresetData);
                }
            } else {
                renderPresetCard(curCh, null);
            }

            const box = byId('tfChLogBox');
            const content = byId('tfChLogContent');
            if (!box || !content) return;
            const allRows = buildYoutubeChannelLogRows(Array.isArray(yt.logs) ? yt.logs : [], curSnap.logs, cid);
            const sig = allRows.map(({ text, level }) => `${level}:${text}`).join('\n');
            if (!isFirstLogRender && sig === lastLogSig) return;
            const selection = window.getSelection();
            if (selection && !selection.isCollapsed && box.contains(selection.anchorNode)) return;
            const prevTop = box.scrollTop;
            const linesHtml = allRows.length
                ? allRows.map((item) => formatLogLineHtml(item.text, item.level)).join('')
                : '<div class="text-slate-400 py-8 text-center">Chưa có nhật ký cho kênh này.</div>';
            content.innerHTML = linesHtml;
            lastLogSig = sig;
            isFirstLogRender = false;
            if (followLogTail) {
                pinLogTail(box);
            } else {
                box.scrollTop = prevTop;
            }
        };

        showDesktopModal('max-w-[840px]', `
            <div class="rounded-2xl border border-[#6c4f83] bg-[#251a31] p-4 space-y-3 text-xs text-slate-100 shadow-2xl">
                <div class="flex items-center justify-between border-b border-[#6c4f83]/50 pb-2.5">
                    <div class="flex items-center gap-2">
                        <span class="text-base">📜</span>
                        <h3 class="text-base font-black text-amber-300">Log theo dõi YouTube · ${esc(ch.username || ch.display_name || cid)}</h3>
                    </div>
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-white/10 hover:bg-rose-600 text-white font-bold">×</button>
                </div>
                <div id="tfChLogSummaryCard" class="rounded-xl border border-[#6c4f83] bg-[#37274a] p-3"></div>
                <div id="tfChLogPresetCard" class="rounded-xl border border-[#3e749c] bg-[#102033] p-3"></div>
                <div id="tfChLogBox" class="h-64 overflow-y-auto custom-scrollbar rounded-xl border border-[#4f86b8] p-3" style="overflow-anchor:none;background:linear-gradient(180deg,#091221 0%,#172238 100%);"><div id="tfChLogContent" class="space-y-1 font-sans text-[11px]"></div></div>
                <div class="flex items-center justify-between pt-1">
                    <button type="button" id="tfChLogClear" class="px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-600 border border-rose-400/50 text-white font-semibold text-xs">🗑️ Xóa log</button>
                    <div class="flex items-center gap-2">
                        <button type="button" id="tfChLogRefresh" class="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 border border-teal-300/50 text-white font-semibold text-xs">🔄 Làm mới</button>
                        <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 border border-indigo-300/50 text-white font-semibold text-xs">Đóng</button>
                    </div>
                </div>
            </div>
        `);
        const logBox = byId('tfChLogBox');
        const logContent = byId('tfChLogContent');
        logBox.addEventListener('scroll', () => {
            // A queued pin owns this layout change. Manual scrolling resumes once it lands.
            if (!logFrame && logBox.clientHeight) {
                followLogTail = logBox.scrollHeight - logBox.scrollTop - logBox.clientHeight <= 8;
            }
        }, { passive: true });
        const logResize = new ResizeObserver(() => pinLogTail(logBox));
        logResize.observe(logBox);
        logResize.observe(logContent);
        renderLogs();
        // Realtime live log refresh every 700ms while modal is open (streams line-by-line!)
        const logPollTimer = setInterval(async () => {
            const modal = byId('tfModalCheckResult');
            if (!modal || modal.classList.contains('hidden') || byId('tfChLogBox') !== logBox) {
                clearInterval(logPollTimer);
                logResize.disconnect();
                if (logFrame) cancelAnimationFrame(logFrame);
                return;
            }
            if (!document.hidden) {
                await refreshState(false);
                if (byId('tfChLogBox') === logBox && !modal.classList.contains('hidden')) renderLogs();
            }
        }, 700);
        byId('tfChLogRefresh')?.addEventListener('click', async () => { await refreshState(false); renderLogs(); });
        byId('tfChLogClear')?.addEventListener('click', async () => {
            if (!confirm(`Xóa nhật ký hiển thị của kênh ${ch.username || cid}?`)) return;
            try {
                await apiCmd('clear_channel_logs', { channel_id: cid });
                await refreshState(false);
                renderLogs();
                toast('Đã xóa log kênh.', 'success');
            } catch (e) { toast(e.message, 'error'); }
        });
    }

    function renderYoutubeTable(snap, rows) {
        const tbody = byId('tfYtTbody');
        if (!tbody) return;
        if (dragSelectCtx?.tbody === tbody) return;
        // Never interrupt user while typing/pasting YouTube URL!
        if (document.activeElement && tbody.contains(document.activeElement) && document.activeElement.hasAttribute('data-tf-yt-url')) {
            return;
        }
        const activeWatchIds = new Set(snap.youtube_watch_active_ids || []);
        byId('tfYtCount').textContent = `(${rows.length} kênh · ${activeWatchIds.size} đang theo dõi 3s)`;
        const presets = snap.presets || [];
        const allPresetNames = presets.map((p) => String(p.name || '').trim())
            .filter((name) => name && name.toLowerCase() !== 'mặc định');
        if (!window.__tfYtPending) window.__tfYtPending = {};
        const ytPending = window.__tfYtPending;
        const nowMs = Date.now();
        const ytVal = (ch, field) => {
            const k = `${ch.id}:${field}`;
            const ov = ytPending[k];
            if (ov) {
                if (nowMs > ov.until || ch[field] === ov.val) {
                    delete ytPending[k];
                } else {
                    return ov.val;
                }
            }
            return ch[field];
        };
        tbody.innerHTML = rows.map((ch, i) => {
            const rt = ch.runtime || {};
            const yw = ch.youtube_watch || {};
            const yt = ch.youtube_tracking || {};
            const hasUrl = Boolean(String(ch.youtube_watch_url || '').trim());
            const monOn = Boolean(ytVal(ch, 'youtube_monitor_enabled'));
            const trackLong = Boolean(ytVal(ch, 'youtube_track_long_videos'));
            const trackShorts = Boolean(ytVal(ch, 'youtube_track_shorts'));
            const autoDl = Boolean(ytVal(ch, 'youtube_auto_download_enabled'));
            const autoRender = Boolean(ytVal(ch, 'youtube_auto_render_enabled'));
            const autoUp = Boolean(ytVal(ch, 'youtube_auto_upload_enabled'));
            const tgOn = Boolean(ytVal(ch, 'telegram_notify_enabled'));
            const hasFormat = Boolean(trackLong || trackShorts);
            const watchRunning = activeWatchIds.has(ch.id) || Boolean(yw.running);
            const upRunning = ['uploading', 'queued', 'rendering', 'queued_render'].includes(rt.status || '');
            const anyRunning = watchRunning || upRunning;
            let statusTxt = 'Thiếu link';
            let pillCls = 'bg-[#3c1522] border-rose-500/70 text-rose-300';
            if (!hasUrl) {
                statusTxt = 'Thiếu link';
                pillCls = 'bg-[#3c1522] border-rose-500/70 text-rose-300';
            } else if (!hasFormat) {
                statusTxt = 'Thiếu định dạng';
                pillCls = 'bg-[#3c1522] border-rose-500/70 text-rose-300';
            } else if (!monOn && !anyRunning) {
                statusTxt = 'Đã tắt';
                pillCls = 'bg-[#3a280e] border-amber-500/70 text-amber-300';
            } else if (watchRunning) {
                const stg = String(yw.stage || '').toLowerCase();
                if (stg === 'downloading') { statusTxt = 'Đang tải'; pillCls = 'bg-[#36270e] border-amber-400/70 text-amber-200'; }
                else if (stg === 'rendering' || stg === 'render_requested') { statusTxt = 'Đang render'; pillCls = 'bg-[#2c1945] border-purple-400/70 text-purple-200'; }
                else if (stg === 'uploading') { statusTxt = 'Đang upload'; pillCls = 'bg-[#0e3240] border-cyan-400/70 text-cyan-200'; }
                else { statusTxt = 'Đang theo dõi'; pillCls = 'bg-[#0d3336] border-cyan-400/70 text-cyan-200'; }
            } else if (upRunning) {
                statusTxt = rt.stage || 'Đang xử lý';
                pillCls = 'bg-[#0e3240] border-cyan-400/70 text-cyan-200';
            } else if (yw.stage === 'error' || yt.last_error) {
                statusTxt = 'Có lỗi';
                pillCls = 'bg-[#3c1522] border-rose-500/70 text-rose-300';
            } else {
                statusTxt = 'Sẵn sàng 3 Giây';
                pillCls = 'bg-[#0f3629] border-emerald-500/70 text-emerald-300';
            }
            const savedPreset = String(ytVal(ch, 'youtube_render_preset') || '').trim();
            const curPreset = savedPreset.toLowerCase() === 'mặc định' ? '' : savedPreset;
            return `
                <tr data-tf-yt-row="${esc(ch.id)}" class="cursor-pointer ${selectedChannelIds.has(ch.id) ? 'tf-row-selected' : ''}">
                    <td class="text-center font-bold text-slate-300">${i + 1}</td>
                    <td class="text-center">${avatarHtml(ch, i)}</td>
                    <td class="min-w-[235px]">
                        <div class="leading-tight whitespace-nowrap"><span data-tf-copy="${esc(ch.display_name || ch.username)}" data-tf-copy-label="Tên kênh" title="Click để copy: ${esc(ch.display_name || ch.username)}" class="tf-copy-chip font-bold text-amber-300 text-[11.5px]">${esc(ch.display_name || ch.username)}</span> <span data-tf-copy="${esc(ch.username)}" data-tf-copy-label="User" title="Click để copy: ${esc(ch.username)}" class="tf-copy-chip text-sky-300 font-normal text-[10.5px]">${esc(ch.username)}</span></div>
                        <input data-tf-yt-url="${esc(ch.id)}" autocomplete="off" spellcheck="false" value="${esc(ch.youtube_watch_url || '')}" placeholder="Dán link kênh YouTube theo dõi..." class="mt-0.5 w-full rounded bg-slate-950 border border-slate-700 focus:border-cyan-400 px-2 py-0.5 text-[10.5px] leading-snug text-white font-mono outline-none" />
                    </td>
                    <td class="text-center max-w-[165px]">
                        <span class="inline-block px-2.5 py-0.5 rounded-md border text-[11px] font-bold whitespace-nowrap ${pillCls}">${esc(statusTxt)}</span>
                    </td>
                    <td class="text-center whitespace-nowrap">
                        <div class="inline-flex flex-col items-center gap-0.5">
                            <label class="inline-flex items-center gap-1 text-[11px] cursor-pointer"><input type="checkbox" data-tf-yt-chk="${esc(ch.id)}" data-field="youtube_monitor_enabled" ${monOn ? 'checked' : ''} class="accent-emerald-500" /> Bật</label>
                            <span class="text-[10px] ${watchRunning ? 'text-emerald-300 animate-pulse font-bold' : 'text-cyan-300 font-semibold'}">${watchRunning ? '● 3s LIVE' : '3 Giây'}</span>
                        </div>
                    </td>
                    <td class="text-center whitespace-nowrap">
                        <div class="inline-flex items-center gap-2.5 text-[11px]">
                            <label class="inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"><input type="checkbox" data-tf-yt-chk="${esc(ch.id)}" data-field="youtube_track_long_videos" ${trackLong ? 'checked' : ''} class="accent-cyan-500" /><span>Video dài</span></label>
                            <label class="inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"><input type="checkbox" data-tf-yt-chk="${esc(ch.id)}" data-field="youtube_track_shorts" ${trackShorts ? 'checked' : ''} class="accent-cyan-500" /><span>Shorts</span></label>
                        </div>
                    </td>
                    <td class="text-center text-[11px] whitespace-nowrap">
                        <label class="inline-flex items-center gap-1 mr-1.5 cursor-pointer"><input type="checkbox" data-tf-yt-chk="${esc(ch.id)}" data-field="youtube_auto_download_enabled" ${autoDl ? 'checked' : ''} class="accent-sky-500" /> Tải</label>
                        <label class="inline-flex items-center gap-1 mr-1.5 cursor-pointer"><input type="checkbox" data-tf-yt-chk="${esc(ch.id)}" data-field="youtube_auto_render_enabled" ${autoRender ? 'checked' : ''} class="accent-amber-500" /> Render</label>
                        <label class="inline-flex items-center gap-1 cursor-pointer"><input type="checkbox" data-tf-yt-chk="${esc(ch.id)}" data-field="youtube_auto_upload_enabled" ${autoUp ? 'checked' : ''} class="accent-emerald-500" /> Upload</label>
                    </td>
                    <td class="text-center whitespace-nowrap">
                        <label class="inline-flex items-center gap-1.5 text-[11px] cursor-pointer whitespace-nowrap"><input type="checkbox" data-tf-yt-chk="${esc(ch.id)}" data-field="telegram_notify_enabled" ${tgOn ? 'checked' : ''} class="accent-sky-500" /><span>Báo Telegram</span></label>
                    </td>
                    <td class="text-center">
                        <button type="button" data-tf-yt-preset-btn="${esc(ch.id)}" data-preset="${esc(curPreset)}" ${autoRender ? '' : 'disabled'} class="relative inline-flex items-center justify-center rounded-lg bg-[#1d2b57] hover:bg-[#243770] border border-sky-400/50 px-7 py-1 text-[11px] font-semibold text-sky-100 transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed max-w-[185px] min-w-[125px]">
                            <span data-tf-yt-preset-lbl="${esc(ch.id)}" class="truncate text-center">${autoRender ? esc(curPreset || 'Chọn cấu hình') : '—'}</span>
                            <i class="fa-solid fa-chevron-down absolute right-2.5 text-[9px] text-sky-300"></i>
                        </button>
                    </td>
                    <td class="text-center whitespace-nowrap">
                        <div class="inline-flex items-center gap-1">
                            <button type="button" data-tf-yt-wstart="${esc(ch.id)}" title="${watchRunning ? 'Đang theo dõi YouTube tự động 3s' : 'Bắt đầu theo dõi YouTube tự động 3s'}" class="tf-btn !w-[76px] !h-[26px] !px-0 !py-0 !text-[11px] !gap-1 ${watchRunning ? 'tf-yt-live-btn' : ''}" style="background:linear-gradient(135deg,#059669,#047857);">${watchRunning ? '<span class="w-1.5 h-1.5 rounded-full bg-lime-300 animate-pulse shrink-0"></span><span>Theo dõi</span>' : 'Theo dõi'}</button>
                            <button type="button" data-tf-yt-wstop="${esc(ch.id)}" title="Dừng theo dõi &amp; dừng xử lý kênh này" class="tf-btn !w-[50px] !h-[26px] !px-0 !py-0 !text-[11px]" style="background:linear-gradient(135deg,#dc2646,#b91c1c);">Dừng</button>
                            <button type="button" data-tf-yt-log="${esc(ch.id)}" title="Xem nhật ký chi tiết kênh" class="tf-btn !w-[44px] !h-[26px] !px-0 !py-0 !text-[11px]" style="background:linear-gradient(135deg,#2563eb,#1d4ed8);">Log</button>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');

        wireCopyChips(tbody);
        wireMultiSelectRows(tbody, 'data-tf-yt-row', rows.map((row) => row.id));
        tbody.querySelectorAll('[data-tf-yt-url]').forEach((inp) => {
            inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } };
            inp.onchange = () => apiCmd('update_youtube_row', { channel_id: inp.getAttribute('data-tf-yt-url'), youtube_watch_url: inp.value.trim() }).then(() => { toast('Đã lưu link YouTube.', 'success'); refreshState(false); }).catch((e) => toast(e.message, 'error'));
        });
        tbody.querySelectorAll('[data-tf-yt-chk]').forEach((chk) => {
            chk.onchange = () => {
                const cid = chk.getAttribute('data-tf-yt-chk');
                const field = chk.dataset.field;
                const val = Boolean(chk.checked);
                const k = `${cid}:${field}`;
                ytPending[k] = { val, until: Date.now() + 5000 };
                // Cập nhật luôn vào snapshot tại chỗ để poll cũ không bao giờ giật ngược checkbox!
                const localCh = (latestState?.snapshot?.channels || []).find((c) => c.id === cid);
                if (localCh) localCh[field] = val;
                if (field === 'youtube_auto_render_enabled') {
                    const presetBtn = chk.closest('tr')?.querySelector('[data-tf-yt-preset-btn]');
                    if (presetBtn) {
                        presetBtn.disabled = !val;
                        presetBtn.querySelector('[data-tf-yt-preset-lbl]').textContent =
                            val ? presetBtn.dataset.preset || 'Chọn cấu hình' : '—';
                    }
                    if (!val) closeFloatingMenus();
                }
                apiCmd('update_youtube_row', { channel_id: cid, [field]: val })
                    .then((result) => {
                        if (ytPending[k]?.val !== val) return;
                        if (field === 'youtube_track_shorts' || field === 'youtube_track_long_videos') {
                            if (result?.runtime_applied) toast('Định dạng đã áp dụng cho kênh đang theo dõi.', 'success');
                            else if (result?.watch_running) toast('Đã lưu định dạng nhưng chưa áp dụng được cho luồng đang chạy.', 'warn');
                        }
                        refreshState(false);
                    })
                    .catch((e) => {
                        if (ytPending[k]?.val !== val) return;
                        delete ytPending[k];
                        toast(e.message, 'error');
                        refreshState(false);
                    });
            };
        });
        tbody.querySelectorAll('[data-tf-yt-preset-btn]').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                if (btn.disabled) return;
                if (!allPresetNames.length) return toast('Chưa có cấu hình render trên máy chạy Agent.', 'warn');
                const cid = btn.getAttribute('data-tf-yt-preset-btn');
                const cur = btn.dataset.preset;
                const html = allPresetNames.map((nm) => `<button type="button" data-tf-ytp-pk="${esc(nm)}" class="tf-util-item ${nm === cur ? 'active' : ''}"><span>${esc(nm)}</span></button>`).join('');
                openCustomDropdown(btn, html, { align: 'center', minWidth: 160, key: 'ytp:' + cid });
                byId('tfCustomDropdownMenu')?.querySelectorAll('[data-tf-ytp-pk]').forEach((opt) => {
                    opt.onclick = async (ev) => {
                        ev.stopPropagation();
                        const val = opt.getAttribute('data-tf-ytp-pk');
                        closeFloatingMenus();
                        btn.setAttribute('data-preset', val);
                        const lblEl = tbody.querySelector(`[data-tf-yt-preset-lbl="${CSS.escape(cid)}"]`);
                        if (lblEl) lblEl.textContent = val;
                        try {
                            await apiCmd('update_youtube_row', { channel_id: cid, youtube_render_preset: val });
                            toast(`Đã đổi cấu hình: ${val}`, 'success');
                        } catch (err) { toast(err.message, 'error'); }
                    };
                });
            };
        });
        tbody.querySelectorAll('[data-tf-yt-wstart]').forEach((b) => {
            b.onclick = async () => {
                const row = b.closest('tr');
                const render = row?.querySelector('[data-field="youtube_auto_render_enabled"]');
                const preset = row?.querySelector('[data-tf-yt-preset-btn]');
                if (render?.checked && !preset?.dataset.preset) {
                    preset?.focus();
                    return toast('Hãy chọn cấu hình render trước khi theo dõi.', 'warn');
                }
                try {
                    await apiCmd('youtube_watch_start', { channel_id: b.getAttribute('data-tf-yt-wstart') });
                    toast('Đã bật theo dõi YouTube 3s!', 'success');
                    refreshState(false);
                } catch (e) { toast(e.message, 'error'); }
            };
        });
        tbody.querySelectorAll('[data-tf-yt-wstop]').forEach((b) => {
            b.onclick = async () => {
                const cid = b.getAttribute('data-tf-yt-wstop');
                try {
                    await apiCmd('youtube_watch_stop', { channel_id: cid }).catch(() => {});
                    await apiCmd('stop_channel', { channel_id: cid }).catch(() => {});
                    toast('Đã dừng theo dõi kênh.', 'warn');
                    refreshState(false);
                } catch (e) { toast(e.message, 'error'); }
            };
        });
        tbody.querySelectorAll('[data-tf-yt-log]').forEach((b) => {
            b.onclick = () => openChannelLogModal(b.getAttribute('data-tf-yt-log'));
        });
    }

    let uploaderDupBoard;
    function uploaderDupCacheKey(board, account) {
        return 'tikflow:dup-result:v1:' + JSON.stringify([board.owner, account.id, account.username.toLowerCase()]);
    }

    function readUploaderDupResult(board, account, agentId) {
        try {
            const data = JSON.parse(sessionStorage.getItem(uploaderDupCacheKey(board, account)) || 'null');
            if (!data?.success || !Array.isArray(data.list)) return null;
            return {
                data,
                username: account.username,
                scanner: createUploaderDupScanner(account, agentId),
                ...window.computeChannelGroupScanStats(data.list, data.dedup_locked),
            };
        } catch (_) {
            return null;
        }
    }

    function saveUploaderDupResult(board, account, scanner, data) {
        board.results.set(account.id, {
            data, username: account.username, scanner,
            ...window.computeChannelGroupScanStats(data.list, data.dedup_locked),
        });
        const { avatar_b64, ...channel } = data.channel || {};
        try {
            sessionStorage.setItem(uploaderDupCacheKey(board, account), JSON.stringify({ ...data, channel }));
        } catch (_) {
            // Browsers with unavailable or full session storage still retain the in-page result.
        }
    }

    function renderUploaderDupBoard() {
        const root = byId('tfDupGroupBoard');
        if (!root || !isActiveTab || activeNav !== 'check_dup' || !isUploaderAllowed()) return;
        const snap = latestState?.snapshot || {};
        const agentId = latestState?.agent_id || snap.machine?.agent_id;
        const owner = JSON.stringify([currentVipUser.username, agentId]);
        if (uploaderDupBoard?.owner !== owner) {
            const previousBoard = uploaderDupBoard;
            const groupFilter = uploaderGroupPreference('duplicate-group', owner);
            uploaderDupBoard = { owner, groupFilter, selected: new Set(), results: new Map(), collapsedGroups: new Set(), showEmptyGroups: false };
            if (previousBoard) window.closeUploaderGroupDetail?.();
        }
        const board = uploaderDupBoard;
        const accounts = snap.channels || [];
        const groups = (snap.groups || []).map((g) => ({ ...g, accounts: [] }));
        const groupById = new Map(groups.map((g) => [g.id, g]));
        const ungrouped = { id: '', name: 'Chưa phân nhóm', accounts: [] };
        const eligible = new Map();
        const ready = (account) => Boolean(account.has_cookie && account.username);
        for (const account of accounts) {
            (groupById.get(account.group_id) || ungrouped).accounts.push(account);
            if (ready(account)) {
                eligible.set(account.id, account);
                const result = board.results.get(account.id);
                if (result?.username && result.username !== account.username) board.results.delete(account.id);
                if (agentId && !board.results.has(account.id)) {
                    const cached = readUploaderDupResult(board, account, agentId);
                    if (cached) board.results.set(account.id, cached);
                }
            }
        }
        if (ungrouped.accounts.length) groups.push(ungrouped);
        const groupFilterKey = (group) => group.id || ungroupedFilter;
        for (const id of board.selected) if (!eligible.has(id)) board.selected.delete(id);
        for (const id of board.results.keys()) if (!eligible.has(id)) board.results.delete(id);
        if (latestState?.online !== false && Array.isArray(snap.groups)
            && !groups.some(group => groupFilterKey(group) === board.groupFilter)) board.groupFilter = '';
        const visible = groups.filter(group => !board.groupFilter || groupFilterKey(group) === board.groupFilter);
        const ids = (group) => group.accounts.filter(ready).map((a) => a.id);
        const tabIds = visible.flatMap(ids);
        const allSelected = (list) => list.length > 0 && list.every((id) => board.selected.has(id));
        const control = (action, label, icon, cls = '', disabled = false, key = '', pressed = null) =>
            `<button type="button" class="${cls}" data-dup-action="${action}" data-dup-key="${esc(key)}"
                ${disabled ? 'disabled' : ''} ${pressed === null ? '' : `aria-pressed="${pressed}"`}>
                <i class="fa-solid ${icon}" aria-hidden="true"></i><span>${esc(label)}</span></button>`;
        const toolbar = (action, label, icon, cls = '', disabled = false) =>
            control(action, label, icon, `tt-cg-btn ${cls}`, disabled);
        const renderCard = (a, index) => {
            const name = a.display_name || a.username || 'TikTok';
            const summary = board.results.get(a.id);
            const selected = board.selected.has(a.id);
            const scanning = board.scanningId === a.id;
            const status = scanning ? ['is-scanning', '⏳ Đang quét…']
                : !ready(a) ? ['is-err', 'Chưa đăng nhập']
                    : summary?.error ? ['is-err', '⚠️ Lỗi · Thử lại']
                        : !summary ? ['', '⚡ Mở & Check']
                            : summary.dup ? ['is-bad', summary.fyp ? `🔴 Trùng ${summary.dup} · 🚨 ${summary.fyp}` : `🔴 Trùng ${summary.dup}/${summary.total}`]
                                : summary.fyp ? ['is-fyp', `🚨 Mất FYP ${summary.fyp}/${summary.total}`]
                                    : summary.dedupLocked || summary.unverified ? ['', `Chưa rõ trùng lặp (${summary.unverified || summary.total})`] : ['is-clean', `✅ Sạch (${summary.total})`];
            const avatarAccount = {
                ...a,
                avatar_b64: summary?.data?.channel?.avatar_b64 || a.avatar_b64,
                avatar_url: summary?.data?.channel?.avatar || a.avatar_url,
            };
            return `<div class="tt-cg-item ${selected ? 'is-selected' : ''} ${scanning ? 'is-scanning' : ''}"
                    data-dup-action="open" data-dup-key="${esc(a.id)}" tabindex="0" role="group" aria-label="${esc(name)}"
                    title="${esc(summary?.error || a.username || name)}">
                <div class="tt-cg-item-top">
                    <div class="tt-cg-select-wrap">
                        <button type="button" class="tt-cg-select-chk" data-dup-action="select" data-dup-key="${esc(a.id)}"
                            ${ready(a) ? '' : 'disabled'} aria-pressed="${selected}" aria-label="Chọn ${esc(name)}">
                            <i class="fa-solid fa-check" aria-hidden="true"></i>
                        </button>
                        <span class="tt-cg-order">${index + 1}</span>
                    </div>
                    <div class="tt-cg-avatar">${esc(name.replace(/^@/, '').charAt(0).toUpperCase())}
                        <img src="${esc(cpAvatarSrc(avatarAccount))}" alt="" loading="lazy" onerror="this.remove()">
                    </div>
                </div>
                <div class="tt-cg-item-footer">
                    <strong class="tt-cg-name" title="${esc(name)}">${esc(name)}</strong>
                    <span class="tt-cg-status-pill ${status[0]}">${esc(status[1])}</span>
                </div>
            </div>`;
        };
        const emptyGroups = board.groupFilter ? [] : visible.filter(group => !group.accounts.length);
        const displayedGroups = board.groupFilter ? visible : visible.filter(group => group.accounts.length);
        const renderGroup = (group) => {
            const members = ids(group);
            const selected = allSelected(members);
            const collapsed = board.collapsedGroups.has(group.id);
            return `<section class="tt-cg-group">
                <div class="tt-cg-group-head">${group.accounts.length ? `
                    <button type="button" class="tf-dup-group-toggle" data-dup-action="collapse-group" data-dup-key="${esc(group.id)}" aria-expanded="${!collapsed}">
                        <i class="fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-down'} text-[9px]" aria-hidden="true"></i>
                        <span class="tt-cg-group-name">${esc(group.name)} (${group.accounts.length})</span>
                    </button>
                    <div class="tt-cg-group-actions">
                        ${control('select-group', selected ? 'Bỏ chọn' : 'Chọn nhóm', 'fa-list-check', 'tt-cg-grp-mini-btn select', !members.length, group.id, selected)}
                        ${control('scan-group', 'Check nhóm', 'fa-bolt', 'tt-cg-grp-mini-btn scan', Boolean(board.batch) || !members.length, group.id)}
                    </div>` : `
                    <span class="tt-cg-group-name">${esc(group.name)} (0)</span>
                    <span class="tf-dup-group-empty">· Chưa có kênh</span>`}
                </div>
                ${group.accounts.length && !collapsed ? `<div class="tt-cg-grid">${group.accounts.map(renderCard).join('')}</div>` : ''}
            </section>`;
        };
        const html = `<div class="tt-cg-board-card">
            <div class="tt-cg-header">
                <div class="tt-cg-heading">
                    <div class="tt-cg-title">Danh sách nhóm kênh</div>
                    <span class="tt-cg-count-pill"><span class="tt-cg-count-groups">${groups.length} nhóm</span>
                        <span class="tt-cg-count-sep">-</span><span class="tt-cg-count-channels">${accounts.length} kênh</span></span>
                </div>
                <div class="tt-cg-progress-slot" aria-live="polite">${board.batch ? `
                    <div class="tt-cg-inline-progress">
                        <span class="tt-cg-progress-text"><i class="fa-solid fa-spinner fa-spin"></i>
                            ${board.batch.done}/${board.batch.total} kênh · ${esc(eligible.get(board.scanningId)?.username || '')}</span>
                        ${toolbar('stop', board.batch.stopped ? 'Đang dừng…' : 'Dừng', 'fa-stop', 'tt-cg-btn-stop', board.batch.stopped)}
                    </div>` : ''}</div>
                <div class="tt-cg-toolbar">
                    ${toolbar('select-tab', allSelected(tabIds) ? 'Bỏ chọn tab' : `Chọn cả tab (${tabIds.length})`, 'fa-list-check', '', !tabIds.length)}
                    ${toolbar('scan-selected', `Check đã chọn (${board.selected.size})`, 'fa-check-double', 'tt-cg-btn-selected', Boolean(board.batch) || !board.selected.size)}
                    ${board.groupFilter ? toolbar('scan-tab', `Check nhóm (${tabIds.length})`, 'fa-bolt', 'tt-cg-btn-tabscan', Boolean(board.batch) || !tabIds.length) : ''}
                    ${toolbar('scan-all', `Check tất cả (${eligible.size})`, 'fa-rocket', 'tt-cg-btn-allscan', Boolean(board.batch) || !eligible.size)}
                    ${toolbar('manage', 'Quản lý nhóm', 'fa-layer-group', 'tt-cg-btn-add')}
                </div>
            </div>
            <div class="tt-cg-filter-strip">
                ${[['', 'Tất cả', accounts.length], ...groups.map(group => [groupFilterKey(group), group.name, group.accounts.length])].map(([key, label, count]) => `<button type="button" data-dup-action="filter-group" data-dup-key="${esc(key)}"
                    class="tt-cg-top-tab ${key === board.groupFilter ? 'is-active' : ''}" aria-pressed="${key === board.groupFilter}" title="${esc(label)} · ${count} kênh">
                    <span class="tt-cg-top-tab-name">${esc(label)}</span>
                    <span class="tt-cg-top-tab-count">${count}</span></button>`).join('')}
            </div>
            <div class="tt-cg-body">${visible.length ? `
                <div class="tf-dup-groups">
                    ${displayedGroups.map(renderGroup).join('')}
                    ${emptyGroups.length ? `<section class="tt-cg-group">
                        <div class="tt-cg-group-head">
                            <button type="button" class="tf-dup-group-toggle" data-dup-action="empty-groups" aria-expanded="${board.showEmptyGroups}">
                                <i class="fa-solid ${board.showEmptyGroups ? 'fa-chevron-down' : 'fa-chevron-right'} text-[9px]" aria-hidden="true"></i>
                                <span>Nhóm trống (${emptyGroups.length})</span>
                            </button>
                        </div>
                        ${board.showEmptyGroups ? `<div class="tf-dup-empty-list">${emptyGroups.map(group => `<span>${esc(group.name)}</span>`).join('')}</div>` : ''}
                    </section>` : ''}
                </div>` : '<div class="tt-cg-empty">Chưa có kênh trong TikFlow Uploader.</div>'}</div>
        </div>`;
        if (board.html !== html) {
            root.innerHTML = html;
            board.html = html;
        }
        const toggle = (list) => {
            const remove = allSelected(list);
            for (const id of list) {
                if (remove) board.selected.delete(id);
                else board.selected.add(id);
            }
            renderUploaderDupBoard();
        };
        const scan = async (list) => {
            if (board.batch) return;
            const batch = board.batch = { total: list.length, done: 0, stopped: false };
            for (const id of list) {
                if (batch.stopped || uploaderDupBoard !== board) break;
                board.scanningId = id;
                renderUploaderDupBoard();
                try {
                    const account = eligible.get(id);
                    const scanner = createUploaderDupScanner(account, agentId);
                    const data = await scanner(0);
                    if (!data.success) throw new Error(data.error || 'Không lấy được dữ liệu Studio.');
                    saveUploaderDupResult(board, account, scanner, data);
                } catch (error) {
                    board.results.set(id, { error: error.message });
                }
                batch.done++;
            }
            board.scanningId = null;
            board.batch = null;
            if (uploaderDupBoard !== board) return;
            renderUploaderDupBoard();
        };
        const detailAdapter = {
            navigation: visible.flatMap(group => group.accounts.filter(ready).map(account => ({
                handle: account.id, username: account.username.replace(/^@+/, ''),
                name: account.display_name || account.username, groupId: group.id, groupName: group.name,
            }))),
            entry(id) {
                const result = board.results.get(id);
                const account = eligible.get(id);
                const data = result?.data;
                if (!data || !account) return null;
                const channel = data.channel || {};
                return {
                    nickname: channel.nickname || account.display_name,
                    avatar: channel.avatar || account.avatar_url,
                    avatar_b64: channel.avatar_b64 || account.avatar_b64,
                    region: channel.region || '',
                    followers_fmt: Number(channel.followers || account.stats?.followers || 0).toLocaleString('vi-VN', { notation: 'compact' }),
                    create_date: channel.createDate,
                    videos: data.list,
                    hasMore: data.hasMore,
                    timings: data.timings,
                    stats: result,
                };
            },
            async scan(id) {
                if (board.batch) throw new Error('Đang quét nhóm. Hãy chờ quét xong rồi thử lại.');
                await scan([id]);
                const result = board.results.get(id);
                if (!result?.data) throw new Error(result?.error || 'Không lấy được dữ liệu Studio.');
            },
            async loadMore(id) {
                const result = board.results.get(id);
                if (!result?.data?.hasMore) return;
                const page = await result.scanner(result.data.maxCursor);
                if (!page.success) throw new Error(page.error || 'Không tải được thêm video Studio.');
                if (board.results.get(id) !== result) return;
                const videos = new Map([...result.data.list, ...(page.list || [])].map(v => [String(v.aweme_id), v]));
                const list = [...videos.values()];
                const data = { ...result.data, list, hasMore: page.hasMore, maxCursor: page.maxCursor };
                saveUploaderDupResult(board, eligible.get(id), result.scanner, data);
                renderUploaderDupBoard();
            },
        };
        root.onclick = (event) => {
            const target = event.target.closest('[data-dup-action]');
            if (!target || target.disabled) return;
            const { dupAction: action, dupKey: key } = target.dataset;
            const group = visible.find((g) => g.id === key);
            switch (action) {
                case 'filter-group':
                    board.groupFilter = key;
                    uploaderGroupPreference('duplicate-group', board.owner, key);
                    renderUploaderDupBoard();
                    break;
                case 'collapse-group':
                    if (!board.collapsedGroups.delete(key)) board.collapsedGroups.add(key);
                    renderUploaderDupBoard();
                    root.querySelector(`[data-dup-action="collapse-group"][data-dup-key="${CSS.escape(key)}"]`)?.focus();
                    break;
                case 'empty-groups':
                    board.showEmptyGroups = !board.showEmptyGroups;
                    renderUploaderDupBoard();
                    root.querySelector('[data-dup-action="empty-groups"]')?.focus();
                    break;
                case 'select': toggle([key]); break;
                case 'select-group': toggle(ids(group)); break;
                case 'select-tab': toggle(tabIds); break;
                case 'scan-group': void scan(ids(group)); break;
                case 'scan-tab': void scan(tabIds); break;
                case 'scan-selected': void scan([...board.selected]); break;
                case 'scan-all': void scan([...eligible.keys()]); break;
                case 'stop': board.batch.stopped = true; renderUploaderDupBoard(); break;
                case 'manage': openGroupsModal(); break;
                case 'open':
                    if (!eligible.has(key)) toast('Kênh này chưa có phiên đăng nhập TikTok.', 'warn');
                    else window.openUploaderGroupDetail?.(detailAdapter, key, event.shiftKey);
                    break;
            }
        };
        root.onkeydown = (event) => {
            if (event.target.dataset.dupAction !== 'open' || !['Enter', ' '].includes(event.key)) return;
            event.preventDefault();
            event.target.click();
        };
    }

    function mergeUploaderDupVideo(video, reference) {
        const id = String(video.aweme_id);
        const groupId = String(reference?.group_id || reference?.groupId || video.group_id || '');
        const original = /^\d{15,24}$/.test(groupId) && groupId !== id;
        const fyp = Boolean(video.is_fyp_restricted || video.shadow || video.shadowban
            || reference?.is_fyp_restricted || reference?.shadow || reference?.is_nff_or_nr);
        const duplicate = Boolean(video.is_dup || original || reference?.is_dup);
        return {
            ...video,
            is_dup: duplicate,
            is_same_channel_dup: Boolean(video.is_same_channel_dup || reference?.is_same_channel_dup),
            group_id: original ? groupId : video.group_id,
            origin_url: reference?.origin_url || (original ? `https://www.tiktok.com/@tiktok/video/${groupId}` : video.origin_url),
            is_fyp_restricted: fyp,
            shadow: fyp,
            shadowReason: reference?.shadowReason || video.shadowReason,
            has_penalty: Boolean(video.has_penalty || reference?.has_penalty || fyp),
            is_crp_punished: Boolean(video.is_crp_punished || reference?.is_crp_punished),
            is_copyright: Boolean(video.is_copyright || reference?.is_copyright),
            is_takedown: Boolean(video.is_takedown || reference?.is_takedown),
            penalty_details: reference?.penalty_details || video.penalty_details,
            date_local: reference?.date_local || video.date_local || (Number(video.create_time) > 0
                ? new Date(Number(video.create_time) * 1000).toLocaleString('vi-VN') : ''),
            quality: reference?.quality || video.quality,
            device: reference?.device || video.device,
            _dup_unverified: !duplicate && (!reference || reference._group_id_only),
        };
    }

    async function fetchUploaderDupReference(account, comparisonIds) {
        const started = performance.now();
        try {
            const response = await fetch('/api/uploader-agent/compare-posts', {
                method: 'POST', headers: { ...getDeviceHeaders(true), ...authHeaders() },
                signal: AbortSignal.timeout(20000),
                body: JSON.stringify({ query: account.username, comparison_ids: comparisonIds }),
            });
            const data = await response.json();
            if (response.ok && data.uploader_comparison && !data.dedup_locked) {
                return { ...data, elapsed: performance.now() - started };
            }
        } catch (_) {
            // Studio results are still usable if the comparison source is unavailable.
        }
        return { list: [], elapsed: performance.now() - started };
    }

    function createUploaderDupScanner(account, agentId) {
        const selectedId = account.id;
        const finish = (result) => {
            if (!result.success) return result;
            const avatar = result.channel?.avatar || account.avatar_url;
            return {
                ...result,
                channel: {
                    ...result.channel,
                    avatar,
                    avatar_b64: result.channel?.avatar_b64 || account.avatar_b64 || '',
                    followers: result.channel?.followers || account.stats?.followers || 0,
                },
            };
        };
        const readStudio = async (cursor) => {
            const data = await apiCmd('direct_check', {
                mode: 'post', duplicate_scan: true, channel_ids: [selectedId], cursor, count: 50,
            }, 90, agentId);
            const list = (data.items || []).map((item) => ({
                ...item,
                date_local: item.date_local || item.date_str || '',
                region: item.region || item.geo || '',
                shadow: Boolean(item.shadowban),
                shadowReason: item.shadow_reason || '',
                has_penalty: Boolean(item.penalty_flag),
                is_private: Number(item.visibility) === 2,
                is_friend: Number(item.visibility) === 3,
            }));
            if (data.api_error && !list.length) return { success: false, error: data.api_error };
            const user = data.user || {};
            const nextCursor = Number(data.next_cursor || 0);
            return finish({
                success: true,
                vip_mode: true,
                channel: {
                    uniqueId: user.username || account.username,
                    nickname: user.display_name || account.display_name,
                    avatar: user.avatar_url || account.avatar_url,
                    avatar_b64: user.avatar_b64 || account.avatar_b64 || '',
                    uid: user.uid,
                    createDate: user.create_date,
                    region: user.country,
                    followers: account.stats?.followers,
                    videoCount: account.stats?.total_videos,
                },
                list,
                studioTimings: data.studio_timings,
                hasMore: Boolean(data.has_more && nextCursor > 0 && nextCursor !== Number(cursor)),
                maxCursor: nextCursor,
            });
        };
        return async (cursor) => {
            const started = performance.now();
            let reference = cursor ? null : fetchUploaderDupReference(account);
            const studio = await readStudio(cursor);
            if (!studio.success) return studio;
            const studioMs = performance.now() - started;
            const videos = studio.list || [];
            if (!reference) {
                const ids = videos.filter(v => Number(v.visibility) === 1 && !v.is_private && !v.is_friend)
                    .map(v => String(v.aweme_id)).filter(id => /^\d{15,24}$/.test(id)).slice(0, 50);
                reference = ids.length ? fetchUploaderDupReference(account, ids) : null;
            }
            const metadata = await reference;
            const byId = new Map((metadata?.list || []).map(row => [String(row.aweme_id), row]));
            const profile = metadata?.channel;
            return {
                ...studio,
                channel: {
                    ...studio.channel,
                    createDate: studio.channel.createDate || profile?.createDate,
                    followers: studio.channel.followers || profile?.followers || 0,
                },
                list: videos.map(video => mergeUploaderDupVideo(video, byId.get(String(video.aweme_id)))),
                timings: { studioMs, referenceMs: metadata?.elapsed, totalMs: performance.now() - started, studioSteps: studio.studioTimings },
            };
        };
    }

    let activeAutoSubTab = 'dedup';
    function switchAutoSubTab(tab) {
        activeAutoSubTab = tab;
        document.querySelectorAll('[data-tf-autotab]').forEach((b) => {
            const on = b.getAttribute('data-tf-autotab') === tab;
            b.className = 'tf-auto-subtab px-3 py-1.5 rounded-lg text-xs ' + (on ? 'font-extrabold bg-cyan-600 text-white' : 'font-bold bg-slate-800 text-slate-300');
        });
        byId('tfAutoPanel_dedup')?.classList.toggle('hidden', tab !== 'dedup');
        byId('tfAutoPanel_monitor')?.classList.toggle('hidden', tab !== 'monitor');
        if (tab === 'monitor') refreshState(true);
    }

    function fitDedupWatchTable() {
        const scroll = byId('tfDedupWatchScroll');
        const table = scroll?.querySelector('table');
        if (!table?.getClientRects().length) return;
        const tenthRow = table.tBodies[0].rows[9];
        const tableTop = tenthRow ? table.getBoundingClientRect().top : 0;
        const frameHeight = scroll.offsetHeight - scroll.clientHeight;
        scroll.style.maxHeight = tenthRow
            ? `${Math.ceil(tenthRow.getBoundingClientRect().bottom - tableTop) + frameHeight}px`
            : '';
    }

    function renderAutoMonitor(snap) {
        const ad = snap.auto_dedup || {};
        const cfg = ad.config || {};
        const enabled = String(cfg.enabled || '0') === '1';
        const interval = Number(cfg.intervalMin) || 30;
        const setSwitch = (id, value) => {
            const input = byId(id);
            if (input.disabled) return;
            input.checked = value;
            input.nextElementSibling.textContent = value ? 'Đang bật' : 'Đang tắt';
        };
        setSwitch('tfDedupEnabled', enabled);
        setSwitch('tfDedupAppeal', String(cfg.autoAppealFyp ?? '1') === '1');
        const intervalSelect = byId('tfDedupInterval');
        if (!intervalSelect.disabled) {
            const values = [...new Set([30, 60, 90, 120, 180, 240, 360, 720, interval])].sort((a, b) => a - b);
            const optionKey = values.join(',');
            if (intervalSelect.dataset.options !== optionKey) {
                intervalSelect.replaceChildren(...values.map((m) => new Option(`${m % 60 === 0 ? `${m / 60} giờ` : `${m} phút`} / lần`, m)));
                intervalSelect.dataset.options = optionKey;
            }
            intervalSelect.value = interval;
        }
        if (!byId('tfDedupAction').disabled) byId('tfDedupAction').value = cfg.action || 'delete';

        const runSet = new Set(ad.running_ids || []);
        const wtbody = byId('tfDedupWatchTbody');
        if (wtbody) {
            const group = (snap.groups || []).find((g) => g.id === dedupGroupId);
            if (!group) dedupGroupId = '';
            const groupBtn = byId('tfDedupGroupBtn');
            groupBtn.innerHTML = group
                ? `${regionFlagImg(group.country_region, 'w-4 h-3', '')}<span>${esc(group.name)} ▾</span>`
                : 'Chọn nhóm ▾';
            const ids = new Set(group ? (snap.channels || []).filter((c) => c.group_id === group.id).map((c) => c.id) : []);
            const wl = (ad.watch_list || []).filter((r) => ids.has(r.profile_id));
            byId('tfDedupWatchCount').textContent = wl.length;
            if (!wl.length) {
                const hint = group
                    ? 'Nhóm này chưa có kênh trong danh sách Tự động quản lý.'
                    : 'Chọn nhóm để xem các kênh trong danh sách Tự động quản lý.';
                wtbody.innerHTML = `<tr><td colspan="7" class="p-6 text-center text-slate-400">${hint}</td></tr>`;
            } else {
                wtbody.innerHTML = wl.map((r) => {
                    const isRun = runSet.has(r.profile_id);
                    const paused = Boolean(r.paused);
                    const lastAt = Number(r.last_check_at) ? new Date(Number(r.last_check_at)).toLocaleString('vi-VN', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false }) : 'Chưa quét';
                    const status = String(r.last_status || 'pending').toLowerCase();
                    const [label, color] = isRun ? ['Đang quét…', 'text-sky-300']
                        : paused ? ['Tạm dừng', 'text-slate-400']
                        : status === 'ok' ? ['OK', 'text-green-400']
                        : status === 'error' ? ['Lỗi', 'text-red-400']
                        : [status[0].toUpperCase() + status.slice(1), 'text-amber-300'];
                    const remaining = Math.max(0, Math.ceil((Number(r.next_check_at || 0) - Date.now()) / 1000));
                    const schedule = paused ? 'Tạm dừng' : !enabled ? 'Đang tắt' : remaining > 0
                        ? `Sau ${interval}p<br><span class="text-sky-400">${Math.floor(remaining / 60)}p ${String(remaining % 60).padStart(2, '0')}s</span>`
                        : '<span class="text-sky-400">Chờ quét</span>';
                    const username = String(r.username || '').trim().replace(/^@/, '');
                    const user = username ? '@' + username : '';
                    const name = r.name || r.username || '';
                    return `
                        <tr>
                            <td class="tf-dd-channel text-amber-300"><div><span aria-hidden="true" class="${enabled && !paused ? 'text-emerald-400' : 'text-slate-500'}">●</span>${user ? `<button type="button" class="tf-copy-chip" data-tf-copy="${esc(user)}" data-tf-copy-label="User" title="Click để copy: ${esc(user)}">${esc(user)}</button>` : '—'}</div></td>
                            <td class="tf-dd-channel text-sky-400"><div>${name ? `<button type="button" class="tf-copy-chip" data-tf-copy="${esc(name)}" data-tf-copy-label="Tên kênh" title="Click để copy: ${esc(name)}">${esc(name)}</button>` : '—'}</div></td>
                            <td class="text-slate-300" title="${Number(r.last_check_at) ? 'Kết quả quét đã lưu trên desktop hoặc web' : ''}">${esc(lastAt)}</td>
                            <td class="text-slate-300">${schedule}</td>
                            <td class="font-bold text-white">${Number(r.deleted_count || 0)}</td>
                            <td class="${color}" title="${esc(r.last_error || '')}">${esc(label)}</td>
                            <td>
                                <div class="inline-flex items-center gap-1">
                                    <button type="button" data-tf-dd-run="${esc(r.profile_id)}" class="tf-btn bg-sky-700" title="Quét kênh này ngay" ${isRun ? 'disabled' : ''}>🔍 Quét</button>
                                    <button type="button" data-tf-dd-pause="${esc(r.profile_id)}" data-paused="${paused ? '0' : '1'}" class="tf-btn ${paused ? 'bg-emerald-700' : 'bg-amber-700'}">${paused ? '▶ Bật' : '⏹ Tắt'}</button>
                                    <button type="button" data-tf-dd-log="${esc(r.profile_id)}" class="tf-btn bg-slate-800">📄 Log</button>
                                    <button type="button" data-tf-dd-del="${esc(r.profile_id)}" class="tf-btn tf-dd-remove">🗑 Gỡ</button>
                                </div>
                            </td>
                        </tr>
                    `;
                }).join('');
                wireCopyChips(wtbody);
                wtbody.querySelectorAll('[data-tf-dd-run]').forEach((b) => { b.onclick = () => apiCmd('auto_dedup_run_now', { profile_id: b.getAttribute('data-tf-dd-run') }).then(() => { toast('Đang quét kênh…', 'info'); refreshState(false); }).catch((e) => toast(e.message, 'error')); });
                wtbody.querySelectorAll('[data-tf-dd-pause]').forEach((b) => { b.onclick = () => apiCmd('auto_dedup_toggle_pause', { profile_id: b.getAttribute('data-tf-dd-pause'), paused: b.dataset.paused === '1' }).then(() => refreshState(false)).catch((e) => toast(e.message, 'error')); });
                wtbody.querySelectorAll('[data-tf-dd-log]').forEach((b) => { b.onclick = () => openDedupLogs(b.dataset.tfDdLog); });
                wtbody.querySelectorAll('[data-tf-dd-del]').forEach((b) => { b.onclick = () => apiCmd('auto_dedup_remove_channel', { profile_id: b.getAttribute('data-tf-dd-del') }).then(() => { toast('Đã gỡ kênh.', 'info'); refreshState(false); }).catch((e) => toast(e.message, 'error')); });
            }
            fitDedupWatchTable();
        }
        renderDedupLogs(ad.logs || []);

        // 5B: Live Chrome Monitor & System Logs
        const grid = byId('tfAutoBrowserGrid');
        if (grid) {
            const chMap = Object.fromEntries((snap.channels || []).map((c) => [c.id, c]));
            const frames = snap.browser_frames || {};
            const ids = Array.from(new Set([...(snap.active_upload_ids || []), ...(snap.open_browser_ids || []), ...Object.keys(frames)]));
            if (!ids.length) {
                grid.innerHTML = `<div class="col-span-full rounded-xl border border-dashed border-slate-700 p-8 text-center text-xs text-slate-400">Chưa có cửa sổ HT Browser nào đang mở hoặc upload. Bấm <b>▶</b> hoặc <b>Mở</b> trên Dashboard để xem trình duyệt live tại đây.</div>`;
            } else {
                grid.innerHTML = ids.map((cid) => {
                    const ch = chMap[cid] || { username: cid, runtime: {} };
                    const rt = ch.runtime || {};
                    const f = frames[cid];
                    const img = f?.image_b64
                        ? `<img src="data:image/jpeg;base64,${f.image_b64}" class="w-full h-52 object-contain bg-black rounded-lg border border-slate-800" />`
                        : `<div class="w-full h-52 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-center text-xs text-slate-500">Đang chụp khung hình HT Browser…</div>`;
                    return `
                        <div class="rounded-xl border border-slate-700 bg-slate-950 p-3 space-y-2">
                            <div class="flex items-center justify-between gap-2">
                                <div class="min-w-0">
                                    <div class="font-extrabold text-xs text-amber-300 truncate">${esc(ch.username)}</div>
                                    <div class="text-[10px] text-slate-400 truncate">${esc(f?.url || rt.message || '')}</div>
                                </div>
                                <span class="px-2 py-0.5 rounded bg-cyan-950 text-cyan-300 font-mono text-[10px]">${Number(rt.progress || 0)}%</span>
                            </div>
                            ${img}
                            <div class="flex items-center justify-between gap-1.5">
                                <div class="flex gap-1.5">
                                    <button type="button" data-tf-show-w="${esc(cid)}" class="tf-btn bg-sky-700">👁 Hiện Chrome</button>
                                    <button type="button" data-tf-hide-w="${esc(cid)}" class="tf-btn bg-slate-700">🙈 Ẩn</button>
                                </div>
                                <button type="button" data-tf-stop-w="${esc(cid)}" class="tf-btn bg-rose-700">⏹ Dừng</button>
                            </div>
                        </div>
                    `;
                }).join('');
                grid.querySelectorAll('[data-tf-show-w]').forEach((b) => { b.onclick = () => apiCmd('show_browser', { channel_id: b.getAttribute('data-tf-show-w') }).then(() => toast('Đã hiện cửa sổ Chrome trên màn hình.', 'success')).catch((e) => toast(e.message, 'error')); });
                grid.querySelectorAll('[data-tf-hide-w]').forEach((b) => { b.onclick = () => apiCmd('hide_browser', { channel_id: b.getAttribute('data-tf-hide-w') }).then(() => toast('Đã ẩn cửa sổ Chrome.', 'info')).catch((e) => toast(e.message, 'error')); });
                grid.querySelectorAll('[data-tf-stop-w]').forEach((b) => { b.onclick = () => apiCmd('stop_channel', { channel_id: b.getAttribute('data-tf-stop-w') }).then(() => refreshState(true)); });
            }
        }
        const flt = byId('tfAutoLogFilter');
        if (flt) {
            const cur = flt.value || 'all';
            flt.innerHTML = ['<option value="all">Tất cả</option>', '<option value="system">Hệ thống</option>', '<option value="render">Render</option>']
                .concat((snap.channels || []).map((c) => `<option value="${esc(c.id)}">${esc(c.username)}</option>`)).join('');
            flt.value = cur;
        }
        const box = byId('tfAutoLogBox');
        if (box) {
            const logs = (snap.logs || []).filter((l) => logChannelFilter === 'all' || l.channel_id === logChannelFilter);
            const lc = { info: 'text-slate-300', success: 'text-emerald-300', warn: 'text-amber-300', error: 'text-rose-400' };
            box.innerHTML = logs.map((l) => `<div class="${lc[l.level] || 'text-slate-300'}"><span class="text-slate-500">[${esc(l.time)}]</span> <span class="text-cyan-400">[${esc(l.channel_id)}]</span> ${esc(l.message)}</div>`).join('') || '<div class="text-slate-500">Chưa có log.</div>';
            box.scrollTop = box.scrollHeight;
        }
    }

    function renderCalendar(snap, allCh) {
        const gMap = Object.fromEntries((snap.groups || []).map((g) => [g.id, g.name]));
        const cMap = Object.fromEntries(allCh.map((c) => [c.id, c.username]));

        // Populate schedule form selects if empty or changed
        const sg = byId('tfSchGroup');
        if (sg && document.activeElement !== sg) {
            const prev = sg.value || selectedGroupId || 'all';
            const counts = new Map();
            for (const channel of allCh) counts.set(channel.group_id, (counts.get(channel.group_id) || 0) + 1);
            sg.innerHTML = [`<option value="all" data-group-region="">Tất cả · ${allCh.length}</option>`]
                .concat((snap.groups || []).map((g) => `<option value="${esc(g.id)}" data-group-region="${esc(g.country_region || '')}">${esc(g.name)} · ${counts.get(g.id) || 0}</option>`)).join('');
            sg.value = prev;
            if (sg.selectedIndex < 0) sg.selectedIndex = 0;
            syncStyledSelect(sg);
        }
        const sc = byId('tfSchChannel');
        if (sc && document.activeElement !== sc) {
            const prev = sc.value;
            sc.innerHTML = allCh.map((c) => `<option value="${esc(c.id)}">${esc(c.username)} (${esc(gMap[c.group_id] || '')})</option>`).join('');
            if (prev) sc.value = prev;
            if (sc.selectedIndex < 0 && sc.options.length) sc.selectedIndex = 0;
            syncStyledSelect(sc);
        }
        if (byId('tfSchDate') && !byId('tfSchDate').value) {
            byId('tfSchDate').value = new Date().toISOString().slice(0, 10);
        }

        // Render saved schedules
        const slist = byId('tfScheduleList');
        if (slist) {
            const schs = snap.schedules || [];
            const wdNames = { 1: 'T2', 2: 'T3', 3: 'T4', 4: 'T5', 5: 'T6', 6: 'T7', 7: 'CN' };
            if (!schs.length) {
                slist.innerHTML = `<div class="rounded-lg border border-dashed border-slate-700 p-3 text-center text-xs text-slate-400">Chưa có lịch hẹn giờ nào. Tạo lịch phía trên để máy chủ tự động đăng đúng giờ!</div>`;
            } else {
                slist.innerHTML = schs.map((s) => {
                    const targetLbl = s.target_type === 'channel'
                        ? `Kênh: ${cMap[s.channel_id] || s.channel_id}`
                        : `Nhóm: ${s.group_id === 'all' ? 'Tất cả' : (gMap[s.group_id] || s.group_id)}`;
                    const modeLbl = s.mode === 'daily'
                        ? 'Hàng ngày'
                        : (s.mode === 'once' ? `1 lần (${s.date})` : `Thứ: ${(s.weekdays || []).map((d) => wdNames[d] || d).join(', ')}`);
                    return `
                        <div class="rounded-xl border ${s.enabled ? 'border-cyan-500/45 bg-[#12182b]' : 'border-slate-800 bg-slate-950/60 opacity-65'} px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div class="flex flex-wrap items-center gap-2.5">
                                <span class="px-2.5 py-1 rounded-lg bg-cyan-950 border border-cyan-500/50 text-cyan-300 font-mono font-black text-sm">${esc(s.time_hhmm)}</span>
                                <div>
                                    <div class="font-extrabold text-white">${esc(s.name)} <span class="text-amber-300 font-semibold">· ${esc(targetLbl)}</span></div>
                                    <div class="text-[11px] text-slate-400">${esc(modeLbl)}${s.render_before_upload ? ' · Render trước' : ''}${s.last_run_status ? ` · <span class="text-emerald-300">${esc(s.last_run_status)}</span>` : ''}</div>
                                </div>
                            </div>
                            <div class="flex items-center gap-2">
                                <label class="inline-flex items-center gap-1 cursor-pointer text-[11px] font-bold ${s.enabled ? 'text-emerald-300' : 'text-slate-400'}">
                                    <input type="checkbox" data-tf-sch-tog="${esc(s.id)}" ${s.enabled ? 'checked' : ''} class="accent-emerald-500" />
                                    <span>${s.enabled ? 'Đang bật' : 'Đã tắt'}</span>
                                </label>
                                <button type="button" data-tf-sch-del="${esc(s.id)}" class="tf-btn bg-rose-800">🗑</button>
                            </div>
                        </div>
                    `;
                }).join('');
                slist.querySelectorAll('[data-tf-sch-tog]').forEach((chk) => {
                    chk.onchange = () => apiCmd('schedule_toggle', { id: chk.getAttribute('data-tf-sch-tog'), enabled: chk.checked }).then(() => refreshState(false)).catch((e) => toast(e.message, 'error'));
                });
                slist.querySelectorAll('[data-tf-sch-del]').forEach((b) => {
                    b.onclick = () => apiCmd('schedule_delete', { id: b.getAttribute('data-tf-sch-del') }).then(() => { toast('Đã xóa lịch đăng.', 'info'); refreshState(false); }).catch((e) => toast(e.message, 'error'));
                });
            }
        }

        const grid = byId('tfCalendarGrid');
        if (!grid) return;
        grid.innerHTML = allCh.map((ch) => {
            const up = Number(ch.uploaded_today || 0);
            const lim = Number(ch.daily_upload_limit || 3);
            const pct = Math.min(100, Math.round((up / Math.max(1, lim)) * 100));
            return `
                <div class="rounded-xl border border-[#3e322c] bg-[#1a1516] p-3 space-y-1.5">
                    <div class="flex items-center justify-between gap-2">
                        <div class="font-extrabold text-xs text-amber-300 truncate">${esc(ch.username)}</div>
                        <span class="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-300">${esc(gMap[ch.group_id] || 'Chưa phân nhóm')}</span>
                    </div>
                    <div class="flex items-center justify-between text-[11px]">
                        <span class="text-slate-400">Chờ up: <b class="text-white">${ch.pending_videos}</b> video</span>
                        <span class="font-bold ${!ch.upload_folder_all && up >= lim ? 'text-emerald-300' : 'text-sky-300'}">${ch.upload_folder_all ? `${up} hôm nay · Hết folder` : `${up}/${lim} hôm nay`}</span>
                    </div>
                    ${ch.upload_folder_all ? '' : `<div class="w-full h-1.5 rounded bg-slate-800 overflow-hidden"><div class="h-full ${up >= lim ? 'bg-emerald-500' : 'bg-orange-500'}" style="width:${pct}%"></div></div>`}
                </div>
            `;
        }).join('');
    }

    let activeSettingsTab = 'download';
    function switchSettingsSubTab(tab) {
        activeSettingsTab = tab;
        document.querySelectorAll('[data-tf-settab]').forEach((b) => {
            const active = b.getAttribute('data-tf-settab') === tab;
            b.className = 'tf-set-tab w-full text-left px-3 py-2 rounded-lg text-xs font-bold transition ' +
                (active ? 'bg-cyan-700/85 text-white shadow' : 'text-slate-300 hover:bg-slate-800');
        });
        ['download', 'proxy', 'backup', 'update', 'maintenance', 'presets'].forEach((k) => {
            byId('tfSetPanel_' + k)?.classList.toggle('hidden', k !== tab);
        });
        if (tab === 'presets' && !activePresetName && latestState?.snapshot?.presets?.length) {
            loadPreset(latestState.snapshot.presets[0].name);
        }
    }

    function renderSettingsPage(snap) {
        const ys = snap.youtube_settings || {};
        const setVal = (id, v) => { const el = byId(id); if (el && document.activeElement !== el) el.value = v ?? ''; };
        const setChk = (id, v) => { const el = byId(id); if (el) el.checked = Boolean(v); };

        setVal('tfSetDlDir', ys.youtube_download_directory || '');
        setVal('tfSetRenderDir', ys.youtube_render_directory || '');
        setVal('tfSetYtKeys', ys.youtube_api_keys || '');
        setVal('tfSetTgToken', ys.youtube_telegram_bot_token || '');
        setVal('tfSetTgChat', ys.youtube_telegram_chat_id || '');

        setChk('tfSetDlProfileProxy', ys.download_use_profile_proxy);
        setVal('tfSetBypassHosts', ys.upload_bypass_hosts || '');
        setChk('tfSetYtProxyEnabled', ys.ytextract_proxy_enabled);
        setVal('tfSetYtProxyList', ys.ytextract_proxy_list || '');
        setVal('tfSetPiaUser', ys.pia_username || '');
        setVal('tfSetPiaPass', ys.pia_password || '');

        setChk('tfSetBackupEnabled', ys.auto_backup_enabled);
        setVal('tfSetBackupTime', ys.auto_backup_time || '03:00');
        setVal('tfSetBackupKeep', ys.auto_backup_keep_days ?? 7);
        setVal('tfSetBackupDir', ys.auto_backup_dir || '');
        if (byId('tfSetBackupStatus') && ys.auto_backup_last && !byId('tfSetBackupStatus').textContent) {
            byId('tfSetBackupStatus').textContent = `Lần backup gần nhất: ${ys.auto_backup_last}`;
        }
        renderChromiumBadge(snap);
        setChk('tfSetAutostart', snap.machine?.autostart_enabled);

        const compBox = byId('tfSetComponents');
        if (compBox) {
            const agentId = latestState?.selected_agent_id || snap.machine?.agent_id || '';
            const showHostBrowser = latestState?.is_host_pc && !agentId.startsWith('pc-');
            const components = (snap.components || []).filter(c => c.id !== 'ht_browser' || showHostBrowser);
            compBox.innerHTML = components.map((c) => {
                const job = c.install_job;
                const running = job && job.status === 'running';
                const description = c.id === 'render_engine'
                    ? 'Tải và chạy Setup trên máy chạy Web Agent để tự cài Render Engine.'
                    : c.description;
                let action = '<span class="text-rose-300">Thiếu</span>';
                if (running) {
                    action = `<span class="text-cyan-300 font-bold">${job.progress || 0}%</span>`;
                } else if (c.installed) {
                    action = '<span class="text-emerald-300 font-bold">✅ Đã có</span>';
                } else if (c.id === 'render_engine') {
                    action = `<a href="${renderEngineDownload}" download aria-label="Tải Setup Render Engine" class="tf-btn bg-amber-600">⬇ Tải Setup</a>`;
                } else if (c.can_install) {
                    action = `<button type="button" data-tf-install-comp="${esc(c.id)}" class="tf-btn bg-amber-600">⬇ Tải</button>`;
                }
                return `
                    <div class="rounded-lg border ${c.installed ? 'border-emerald-500/40 bg-emerald-950/20' : 'border-amber-500/50 bg-amber-950/20'} p-2.5 text-xs">
                        <div class="flex items-center justify-between gap-2">
                            <span class="font-extrabold text-white">${esc(c.name)}</span>
                            ${action}
                        </div>
                        <div class="text-[10px] text-slate-400 truncate mt-1" title="${esc(c.path || description)}">${esc(running ? job.message : (c.path || description))}</div>
                    </div>
                `;
            }).join('');
            compBox.querySelectorAll('[data-tf-install-comp]').forEach((b) => {
                b.onclick = () => apiCmd('install_component', { component_id: b.getAttribute('data-tf-install-comp') }).then(() => toast('Đang tải thành phần trên máy…', 'info')).catch((e) => toast(e.message, 'error'));
            });
        }

        const psel = byId('tfPresetSelect');
        if (psel) {
            const presets = snap.presets || [];
            psel.innerHTML = presets.map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('');
            if (activePresetName) psel.value = activePresetName;
        }
    }

    function showLoadingOverlay(title, userLabel = '') {
        const ov = byId('tfGlobalOverlay');
        if (!ov) return;
        byId('tfOverlayTitle').textContent = title || 'Đang xử lý...';
        byId('tfOverlaySub').innerHTML = userLabel
            ? `User: <span class="text-amber-400 font-extrabold">${esc(userLabel)}</span>`
            : '';
        ov.classList.remove('hidden');
    }

    function hideLoadingOverlay() {
        byId('tfGlobalOverlay')?.classList.add('hidden');
    }

    async function withOverlay(title, userLabel, fn) {
        showLoadingOverlay(title, userLabel);
        try {
            return await fn();
        } finally {
            hideLoadingOverlay();
        }
    }

    function channelLabelById(cid) {
        const ch = (latestState?.snapshot?.channels || []).find((c) => c.id === cid);
        return ch ? (ch.username || ch.email || ch.id) : (cid || '');
    }

    function showCheckResultModal(title, htmlBody) {
        const box = byId('tfModalCheckDialogBox');
        if (box) box.className = 'w-full max-w-3xl';
        byId('tfCheckResultCustomWrap')?.classList.add('hidden');
        byId('tfCheckResultDefaultWrap')?.classList.remove('hidden');
        byId('tfCheckResultTitle').textContent = title;
        byId('tfCheckResultBody').innerHTML = htmlBody;
        byId('tfModalCheckResult').classList.remove('hidden');
    }

    function showDesktopModal(maxWidthCls, htmlContent) {
        const box = byId('tfModalCheckDialogBox');
        if (box) box.className = `w-full ${maxWidthCls || 'max-w-lg'}`;
        byId('tfCheckResultDefaultWrap')?.classList.add('hidden');
        const cw = byId('tfCheckResultCustomWrap');
        if (cw) {
            cw.innerHTML = htmlContent;
            cw.classList.remove('hidden');
        }
        byId('tfModalCheckResult').classList.remove('hidden');
    }

    function closeDesktopModal() {
        byId('tfModalCheckResult')?.classList.add('hidden');
    }

    function syncTitleModeCards(val, inputId = 'tfAccTitleMode') {
        const input = byId(inputId);
        if (!input) return;
        const cur = val ?? 'none';
        input.value = cur;
        input.parentElement.querySelectorAll('.tf-tmode-card').forEach((card) => {
            const on = card.dataset.tfTmode === cur;
            card.setAttribute('aria-pressed', String(on));
            card.className = 'tf-tmode-card text-left p-3 rounded-xl transition ' + (on
                ? 'border-2 border-emerald-400/75 bg-emerald-900/45 shadow-md'
                : 'border border-indigo-400/35 bg-[#202658]/70 hover:bg-[#272f6a]');
            const dot = card.querySelector('.tf-tmode-dot');
            if (dot) {
                dot.className = 'tf-tmode-dot mt-0.5 w-4 h-4 rounded-full shrink-0 ' + (on
                    ? 'border-4 border-sky-400 bg-white'
                    : 'border-2 border-slate-400 bg-slate-200');
            }
        });
    }

    function switchAccountModalTab(mode) {
        const isBulk = mode === 'bulk';
        byId('tfAccountForm')?.classList.toggle('hidden', isBulk);
        byId('tfBulkImportForm')?.classList.toggle('hidden', !isBulk);
        if (byId('tfAccTabSingle')) {
            byId('tfAccTabSingle').className = 'px-3.5 py-1.5 rounded-xl text-xs ' + (!isBulk ? 'font-extrabold bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow' : 'font-bold bg-white/10 hover:bg-white/15 text-slate-200');
        }
        if (byId('tfAccTabBulk')) {
            byId('tfAccTabBulk').className = 'px-3.5 py-1.5 rounded-xl text-xs ' + (isBulk ? 'font-extrabold bg-gradient-to-r from-orange-500 to-rose-500 text-white shadow' : 'font-bold bg-white/10 hover:bg-white/15 text-slate-200');
        }
    }

    async function loadPreset(name) {
        if (!name) return;
        try {
            const res = await apiCmd('get_preset', { name });
            activePresetName = res.name;
            activePresetData = res.data || {};
            const d = activePresetData;
            byId('tfPName').value = res.name;
            byId('tfPRenderMode').value = d.render_mode || 'GPU Max (Hybrid)';
            byId('tfPQuality').value = d.quality || '1080p FHD';
            byId('tfPFps').value = d.fps ?? 30;
            byId('tfPBitrate').value = d.bitrate ?? 6;
            byId('tfPSpeed').value = d.speed ?? 1.0;
            byId('tfPVolume').value = d.volume ?? 1.0;
            byId('tfPCutStart').value = d.cut_start ?? 0;
            byId('tfPCutEnd').value = d.cut_end ?? 0;
            byId('tfPScalePct').value = d.scale_pct_val ?? 100;
            byId('tfPPartPrefix').value = d.part_prefix ?? 'Part';
            byId('tfPLang').value = d.text_language ?? 'Tiếng Anh';
            byId('tfPVideoToBg').checked = Boolean(d.video_to_bg);
            byId('tfPCutHighlight').checked = Boolean(d.cut_highlight);
            byId('tfPSaveTxt').checked = Boolean(d.save_source_name_txt);
            byId('tfPresetJson').value = JSON.stringify(d, null, 4);
        } catch (e) { toast(e.message, 'error'); }
    }

    // ── Reusable Custom Gradient Pickers (with Real Flag PNGs & Click-Toggle!) ──
    function syncGroupPickerUi(inputId, dispId) {
        const snap = latestState?.snapshot || {};
        const val = byId(inputId)?.value || '';
        const grp = (snap.groups || []).find((g) => g.id === val);
        const disp = byId(dispId);
        if (!disp) return;
        if (!grp) {
            disp.innerHTML = `<i class="fa-solid fa-folder-open text-slate-400 text-xs"></i><span class="text-slate-300">-- Chưa phân nhóm --</span>`;
        } else {
            const fl = regionFlagImg(grp.country_region, 'w-5 h-3.5', '<span class="inline-flex items-center justify-center w-4 h-3.5 rounded bg-emerald-500 text-white text-[9px] font-black shrink-0">✓</span>');
            disp.innerHTML = `${fl}<span class="truncate">${esc(grp.name)}</span>`;
        }
    }
    function syncRegionPickerUi(inputId, dispId) {
        const snap = latestState?.snapshot || {};
        const val = byId(inputId)?.value || 'none';
        const reg = (snap.pia_regions || []).find((r) => r.id === val);
        const lbl = REGION_LABELS[val] || reg?.label || 'Không chọn';
        const disp = byId(dispId);
        if (!disp) return;
        disp.innerHTML = `${regionFlagImg(val, 'w-5 h-3.5')}<span class="truncate">${esc(lbl)}</span>`;
    }
    function syncProxyPickerUi(inputId, dispId) {
        const snap = latestState?.snapshot || {};
        const val = byId(inputId)?.value || '';
        const px = (snap.proxies || []).find((p) => p.id === val);
        const disp = byId(dispId);
        if (!disp) return;
        if (!px) {
            disp.innerHTML = `<span class="text-slate-300">⛔ Không chọn Proxy</span>`;
        } else {
            const fl = px.country ? regionFlagImg(px.country, 'w-4 h-3', '') : '<i class="fa-solid fa-server text-sky-400 text-xs"></i>';
            const lbl = px.host && px.port
                ? `${String(px.protocol || 'http').toUpperCase()} · ${px.host}:${px.port}${px.country ? ' (' + px.country + ')' : ''}`
                : (px.label || px.raw || px.id);
            disp.innerHTML = `${fl}<span class="truncate font-mono text-[11px]">${esc(lbl)}</span>`;
        }
    }
    function bindAccountGroupPicker(btnId, inputId, dispId) {
        const btn = byId(btnId);
        if (!btn) return;
        btn.onclick = (e) => {
            e.stopPropagation();
            const snap = latestState?.snapshot || {};
            const curVal = byId(inputId)?.value || '';
            const groups = snap.groups || [];
            const html = [
                `<button type="button" data-tf-create-group class="tf-util-item"><i class="fa-solid fa-plus text-emerald-300 w-4 text-center"></i><span>Tạo nhóm mới</span></button>`,
                `<button type="button" data-tf-pk="" class="tf-util-item ${!curVal ? 'active' : ''}"><i class="fa-solid fa-folder-open text-slate-300 w-4 text-center"></i><span>-- Chưa phân nhóm --</span></button>`,
            ].concat(groups.map((g) => {
                const fl = regionFlagImg(g.country_region, 'w-5 h-3.5', '<span class="inline-flex items-center justify-center w-4 h-3.5 rounded bg-emerald-500 text-white text-[9px] font-black shrink-0">✓</span>');
                return `<button type="button" data-tf-pk="${esc(g.id)}" class="tf-util-item ${curVal === g.id ? 'active' : ''}">${fl}<span>${esc(g.name)}</span></button>`;
            })).join('');
            openCustomDropdown(btn, html, { align: 'center', minWidth: Math.round(btn.getBoundingClientRect().width), key: 'grp:' + btnId });
            const menu = byId('tfCustomDropdownMenu');
            const createOption = menu?.querySelector('[data-tf-create-group]');
            if (createOption) {
                createOption.onclick = (event) => {
                    event.stopPropagation();
                    closeFloatingMenus();
                    openGroupFormModal(null, (group) => {
                        byId(inputId).value = group.id;
                        syncGroupPickerUi(inputId, dispId);
                        btn.focus();
                    });
                };
            }
            menu?.querySelectorAll('[data-tf-pk]').forEach((opt) => {
                opt.onclick = (ev) => {
                    ev.stopPropagation();
                    const v = opt.getAttribute('data-tf-pk') || '';
                    if (byId(inputId)) byId(inputId).value = v;
                    syncGroupPickerUi(inputId, dispId);
                    closeFloatingMenus();
                };
            });
        };
    }
    function bindRegionPickerBtn(btnId, inputId, dispId, onPicked = null) {
        const btn = byId(btnId);
        if (!btn) return;
        btn.onclick = (e) => {
            e.stopPropagation();
            const snap = latestState?.snapshot || {};
            const curVal = byId(inputId)?.value || 'none';
            const regions = snap.pia_regions || [];
            const html = regions.map((r) => {
                const lbl = REGION_LABELS[r.id] || r.label;
                return `<button type="button" data-tf-pk="${esc(r.id)}" class="tf-util-item ${curVal === r.id ? 'active' : ''}">${regionFlagImg(r.id, 'w-5 h-3.5')}<span>${esc(lbl)}</span></button>`;
            }).join('');
            openCustomDropdown(btn, html, { align: 'center', minWidth: Math.round(btn.getBoundingClientRect().width), key: 'reg:' + btnId });
            byId('tfCustomDropdownMenu')?.querySelectorAll('[data-tf-pk]').forEach((opt) => {
                opt.onclick = (ev) => {
                    ev.stopPropagation();
                    const v = opt.getAttribute('data-tf-pk') || 'none';
                    if (byId(inputId)) byId(inputId).value = v;
                    syncRegionPickerUi(inputId, dispId);
                    closeFloatingMenus();
                    if (typeof onPicked === 'function') onPicked(v);
                };
            });
        };
    }
    function bindProxyPickerBtn(btnId, inputId, dispId) {
        const btn = byId(btnId);
        if (!btn) return;
        btn.onclick = (e) => {
            e.stopPropagation();
            const snap = latestState?.snapshot || {};
            const curVal = byId(inputId)?.value || '';
            const proxies = snap.proxies || [];
            const html = [
                `<button type="button" data-tf-pk="" class="tf-util-item ${!curVal ? 'active' : ''}"><span>⛔ Không chọn Proxy</span></button>`,
            ].concat(proxies.map((p) => {
                const fl = p.country ? regionFlagImg(p.country, 'w-4 h-3', '') : '<i class="fa-solid fa-server text-sky-400 text-xs"></i>';
                const lbl = p.host && p.port
                    ? `${String(p.protocol || 'http').toUpperCase()} · ${p.host}:${p.port}${p.country ? ' (' + p.country + ')' : ''}`
                    : (p.label || p.raw || p.id);
                return `<button type="button" data-tf-pk="${esc(p.id)}" class="tf-util-item ${curVal === p.id ? 'active' : ''}">${fl}<span class="font-mono text-[11px]">${esc(lbl)}</span></button>`;
            })).join('');
            openCustomDropdown(btn, html, { align: 'center', minWidth: Math.round(btn.getBoundingClientRect().width), key: 'px:' + btnId });
            byId('tfCustomDropdownMenu')?.querySelectorAll('[data-tf-pk]').forEach((opt) => {
                opt.onclick = (ev) => {
                    ev.stopPropagation();
                    const v = opt.getAttribute('data-tf-pk') || '';
                    if (byId(inputId)) byId(inputId).value = v;
                    syncProxyPickerUi(inputId, dispId);
                    closeFloatingMenus();
                };
            });
        };
    }

    // ── Modals & Actions ────────────────────────────────────────────────
    const quickEditFieldClass = 'w-full rounded-xl bg-[#1a2b4d] border border-sky-400/40 px-3 py-2 text-white';

    function folderInputMarkup(id, placeholder, value = '') {
        return `<div class="flex gap-2">
            <input id="${id}" autocomplete="off" spellcheck="false" class="${quickEditFieldClass} min-w-0 font-mono"
                placeholder="${esc(placeholder)}" value="${esc(value)}">
            <button type="button" id="${id}Pick" class="tf-btn bg-blue-600 shrink-0">Chọn</button>
        </div>`;
    }

    function wireFolderPicker(id, agentId) {
        const input = byId(id);
        const button = byId(id + 'Pick');
        const pick = () => {
            const currentAgent = selectedAgentId || latestState?.selected_agent_id || latestState?.snapshot?.machine?.agent_id;
            if (agentId && currentAgent && agentId !== currentAgent) {
                throw new Error('Máy đã chọn vừa thay đổi. Mở lại bảng để chọn folder trên máy hiện tại.');
            }
            return apiCmd('pick_folder', { initial_dir: input.value.trim() }, 120);
        };
        button.onclick = async () => {
            button.disabled = true;
            try {
                let result;
                try {
                    result = await pick();
                } catch (error) {
                    if (error.status !== 503) throw error;
                    const state = await apiState(false, agentId || selectedAgentId);
                    if (!state.online || (agentId && state.selected_agent_id !== agentId)) {
                        throw new Error('Web Agent trên máy đang chọn chưa trực tuyến. Bạn có thể dán đường dẫn hoặc bấm Chọn lại khi máy kết nối.');
                    }
                    result = await pick();
                }
                if (result?.path) input.value = result.path;
            } catch (error) {
                toast(error.message, 'error');
            } finally {
                button.disabled = false;
            }
        };
    }

    function openAssignFolderModal(ids, channel = null) {
        const agentId = latestState?.selected_agent_id || selectedAgentId;
        showDesktopModal('max-w-lg', `
            <form id="tfAssignFolderForm" class="space-y-3 rounded-2xl border border-indigo-400/50 bg-[#1c2050] p-5 text-sm text-white">
                <h3 class="text-lg font-bold text-amber-300">Gán folder cho ${ids.length} kênh</h3>
                <label for="tfAssignFolderPath" class="block text-sky-300">${channel ? 'Folder video' : 'Folder gốc chứa video'}</label>
                ${folderInputMarkup('tfAssignFolderPath', 'Dán đường dẫn folder…', channel?.folder || '')}
                <div class="flex justify-end gap-2">
                    <button type="button" id="tfAssignFolderCancel" class="tf-btn bg-indigo-700">Hủy</button>
                    <button type="submit" class="tf-btn bg-orange-600">Gán folder</button>
                </div>
            </form>`);
        wireFolderPicker('tfAssignFolderPath', agentId);
        byId('tfAssignFolderCancel').onclick = closeDesktopModal;
        byId('tfAssignFolderPath').focus();
        byId('tfAssignFolderForm').onsubmit = async (event) => {
            event.preventDefault();
            const path = byId('tfAssignFolderPath').value.trim();
            if (!path) return toast('Nhập đường dẫn hoặc chọn folder.', 'warn');
            const button = event.submitter;
            if (button) button.disabled = true;
            try {
                const result = channel
                    ? await apiCmd('save_channel', { id: channel.id, username: channel.username, folder: path }, undefined, agentId)
                    : await apiCmd('assign_folder_bulk', { channel_ids: ids, parent_folder: path }, undefined, agentId);
                closeDesktopModal();
                toast(`Đã gán folder cho ${channel ? 1 : result.assigned} kênh.`, 'success');
                await refreshState(false);
            } catch (error) {
                toast(error.message, 'error');
            } finally {
                if (button) button.disabled = false;
            }
        };
    }

    function bindQuickEditPicker(id, options) {
        const input = byId(id);
        const button = byId(id + 'Btn');
        const display = byId(id + 'Disp');
        const optionLabel = ({ icon = '', label }) => `${icon}<span class="truncate">${esc(label)}</span>`;
        display.innerHTML = optionLabel(options[0]);
        button.onclick = (event) => {
            event.stopPropagation();
            const items = options.map((option) => `
                <button type="button" data-tf-quick-choice="${esc(option.value)}" class="tf-util-item ${input.value === option.value ? 'active' : ''}">
                    ${optionLabel(option)}
                </button>`).join('');
            openCustomDropdown(button, items, { minWidth: Math.round(button.getBoundingClientRect().width), key: id });
            byId('tfCustomDropdownMenu').querySelectorAll('[data-tf-quick-choice]').forEach((item) => {
                item.onclick = (click) => {
                    click.stopPropagation();
                    const option = options.find(({ value }) => value === item.dataset.tfQuickChoice);
                    input.value = option.value;
                    display.innerHTML = optionLabel(option);
                    closeFloatingMenus();
                    button.focus();
                };
            });
        };
    }

    function openBulkAccountEdit(targets) {
        const snap = latestState?.snapshot || {};
        const agentId = latestState?.selected_agent_id || selectedAgentId;
        const ids = targets.map((ch) => ch.id);
        const regions = [
            { value: '', label: 'Giữ nguyên', icon: '<i class="fa-solid fa-globe w-4 text-center text-sky-300" aria-hidden="true"></i>' },
            { value: 'none', label: 'Không dùng PIA', icon: '<i class="fa-solid fa-ban w-4 text-center text-slate-400" aria-hidden="true"></i>' },
            ...(snap.pia_regions || []).filter((r) => r.id !== 'none').map((r) => ({
                value: r.id, label: REGION_LABELS[r.id] || r.label || r.id, icon: regionFlagImg(r.id, 'w-5 h-3.5'),
            }))];
        const proxies = [
            { value: '', label: 'Giữ nguyên', icon: '<i class="fa-solid fa-server w-4 text-center text-sky-300" aria-hidden="true"></i>' },
            ...(snap.proxies || []).map((p) => ({
                value: p.id,
                label: p.host && p.port ? `${String(p.protocol || 'http').toUpperCase()} · ${p.host}:${p.port}` : (p.label || p.id),
                icon: p.country ? regionFlagImg(p.country, 'w-4 h-3', '') : '<i class="fa-solid fa-server text-sky-400 text-xs"></i>',
            }))];
        const titleCards = byId('tfAccTitleMode').nextElementSibling.outerHTML;
        const picker = (id) => `
            <input type="hidden" id="${id}" value="">
            <button type="button" id="${id}Btn" class="${quickEditFieldClass} flex items-center justify-between gap-2 font-semibold hover:bg-[#223863] transition">
                <span id="${id}Disp" class="inline-flex items-center gap-2 min-w-0 truncate"></span>
                <i class="fa-solid fa-chevron-down text-sky-300 text-[10px]" aria-hidden="true"></i>
            </button>`;
        showDesktopModal('max-w-[670px]', `
            <form id="tfQuickAccountEdit" class="space-y-3 rounded-2xl border border-indigo-400/50 p-5 text-sm text-white"
                  style="background:linear-gradient(155deg,#1b174b,#14213f)">
                <h3 class="text-lg font-bold text-amber-300">Sửa ${ids.length} kênh đã chọn</h3>
                <div class="grid gap-3 sm:grid-cols-2">
                    <div class="space-y-1"><label for="tfQuickRegionBtn" class="text-sky-300">Server PIA/SOCKS5</label>${picker('tfQuickRegion')}</div>
                    <div class="space-y-1"><label for="tfQuickProxyBtn" class="text-sky-300">Proxy riêng</label>${picker('tfQuickProxy')}</div>
                </div>
                <label for="tfQuickFolder" class="block text-sky-300">Folder video</label>
                ${folderInputMarkup('tfQuickFolder', 'Dán đường dẫn chung hoặc để trống để giữ nguyên')}
                <div class="space-y-1.5">
                    <div class="flex items-center justify-between gap-2">
                        <span class="text-sky-300 font-semibold">Chế độ tiêu đề</span>
                        <button type="button" id="tfQuickTitleKeep" class="rounded-lg border border-indigo-400/40 bg-indigo-500/20 px-2.5 py-1 text-xs font-bold text-slate-200 transition hover:brightness-125 aria-pressed:border-emerald-300 aria-pressed:bg-emerald-400 aria-pressed:text-emerald-950">Giữ nguyên</button>
                    </div>
                    <input type="hidden" id="tfQuickTitle" value="">
                    ${titleCards}
                </div>
                <div class="flex justify-end gap-2">
                    <button type="button" id="tfQuickEditCancel" class="tf-btn bg-indigo-500 hover:brightness-125">Hủy</button>
                    <button type="submit" class="tf-btn hover:brightness-125" style="background:linear-gradient(135deg,#ff4d6d,#ff8c24)">Lưu thay đổi</button>
                </div>
            </form>`);
        wireFolderPicker('tfQuickFolder', agentId);
        bindQuickEditPicker('tfQuickRegion', regions);
        bindQuickEditPicker('tfQuickProxy', proxies);
        const setTitle = (value) => {
            syncTitleModeCards(value, 'tfQuickTitle');
            byId('tfQuickTitleKeep').setAttribute('aria-pressed', String(!value));
        };
        byId('tfQuickAccountEdit').querySelectorAll('.tf-tmode-card').forEach((card) => {
            card.onclick = () => setTitle(card.dataset.tfTmode);
        });
        byId('tfQuickTitleKeep').onclick = () => setTitle('');
        setTitle('');
        byId('tfQuickEditCancel').onclick = closeDesktopModal;
        byId('tfQuickAccountEdit').onsubmit = async (event) => {
            event.preventDefault();
            const region = byId('tfQuickRegion').value;
            const proxy = byId('tfQuickProxy').value;
            const folder = byId('tfQuickFolder').value.trim();
            const title = byId('tfQuickTitle').value;
            if (!region && !proxy && !folder && !title) return toast('Chọn mục cần thay đổi.', 'warn');
            const button = event.submitter;
            if (button) button.disabled = true;
            const command = (action, payload) => apiCmd(action, payload, undefined, agentId);
            try {
                const results = await Promise.allSettled(targets.map(async (ch) => {
                    if (region) {
                        const route = { channel_id: ch.id, pia_region: region };
                        if (!ch.proxy_id || ch.proxy_id.startsWith('pia_pool:')) {
                            Object.assign(route, { proxy_id: '', raw_proxy: '' });
                        } else if (ch.proxy_id) {
                            route.proxy_id = ch.proxy_id;
                        }
                        await command('set_channel_route', route);
                    }
                    if (folder || title) {
                        await command('save_channel', {
                            id: ch.id, username: ch.username, ...(folder ? { folder } : {}), ...(title ? { title_mode: title } : {}),
                        });
                    }
                }));
                const failure = results.find((result) => result.status === 'rejected');
                if (failure) throw new Error(`Đã cập nhật ${results.filter((result) => result.status === 'fulfilled').length}/${ids.length} kênh. ${failure.reason.message}`);
                if (proxy) {
                    const result = await command('assign_proxy_bulk', { channel_ids: ids, proxy_id: proxy });
                    if (result.assigned !== ids.length) throw new Error(`Đã gán proxy cho ${result.assigned}/${ids.length} kênh.`);
                }
                closeDesktopModal();
                toast(`Đã cập nhật ${ids.length} kênh.`, 'success');
            } catch (error) {
                toast(error.message, 'error');
            } finally {
                if (button) button.disabled = false;
                await refreshState(false);
            }
        };
    }

    function openAccountModal(cid = '', initialTab = 'single') {
        const snap = latestState?.snapshot || {};
        const ch = cid ? (snap.channels || []).find((x) => x.id === cid) : null;
        byId('tfAccModalTitle').textContent = ch ? `Sửa kênh ${ch.username}` : 'Thêm kênh mới';
        if (byId('tfAccSubmitBtn')) byId('tfAccSubmitBtn').textContent = ch ? 'Lưu thay đổi' : 'Thêm kênh';
        byId('tfAccEditExtras')?.classList.toggle('hidden', !ch);
        byId('tfAccId').value = ch?.id || '';
        byId('tfAccUser').value = ch?.username || '';
        byId('tfAccDisplay').value = ch?.display_name || '';
        byId('tfAccEmail').value = ch?.email || '';
        const passwordInput = byId('tfAccPass');
        passwordInput.value = '';
        passwordInput.disabled = Boolean(ch);
        passwordInput.classList.toggle('hidden', Boolean(ch));
        byId('tfAccEditPass').classList.toggle('hidden', !ch);
        if (byId('tfAccOAuth')) byId('tfAccOAuth').value = '';
        byId('tfAccOAuthSaved')?.classList.toggle('hidden', !ch?.has_outlook_oauth);
        byId('tfAccFolder').value = ch?.folder || '';
        syncTitleModeCards(ch?.title_mode || 'smart');
        byId('tfAccLimit').value = ch?.daily_upload_limit || 3;
        byId('tfAccLimit').disabled = Boolean(ch?.upload_folder_all);

        const defGrp = ch ? ch.group_id || '' : (latestState?.snapshot?.groups || []).find(group => group.id === selectedGroupId)?.id || '';
        const defReg = ch?.pia_region || 'us-new-york';
        const defPx = ch?.proxy_id || '';

        if (byId('tfAccGroup')) byId('tfAccGroup').value = defGrp;
        if (byId('tfBulkGroup')) byId('tfBulkGroup').value = defGrp;
        if (byId('tfAccRegion')) byId('tfAccRegion').value = defReg;
        if (byId('tfBulkRegion')) byId('tfBulkRegion').value = defReg;
        if (byId('tfAccProxySelect')) byId('tfAccProxySelect').value = defPx;
        if (byId('tfBulkProxy')) byId('tfBulkProxy').value = defPx;

        syncGroupPickerUi('tfAccGroup', 'tfAccGroupDisp');
        syncGroupPickerUi('tfBulkGroup', 'tfBulkGroupDisp');
        syncRegionPickerUi('tfAccRegion', 'tfAccRegionDisp');
        syncRegionPickerUi('tfBulkRegion', 'tfBulkRegionDisp');
        syncProxyPickerUi('tfAccProxySelect', 'tfAccProxyDisp');
        syncProxyPickerUi('tfBulkProxy', 'tfBulkProxyDisp');

        bindAccountGroupPicker('tfAccGroupBtn', 'tfAccGroup', 'tfAccGroupDisp');
        bindAccountGroupPicker('tfBulkGroupBtn', 'tfBulkGroup', 'tfBulkGroupDisp');
        bindRegionPickerBtn('tfAccRegionBtn', 'tfAccRegion', 'tfAccRegionDisp');
        bindRegionPickerBtn('tfBulkRegionBtn', 'tfBulkRegion', 'tfBulkRegionDisp');
        bindProxyPickerBtn('tfAccProxyBtn', 'tfAccProxySelect', 'tfAccProxyDisp');
        bindProxyPickerBtn('tfBulkProxyBtn', 'tfBulkProxy', 'tfBulkProxyDisp');

        switchAccountModalTab(ch ? 'single' : initialTab);
        byId('tfModalAccount').classList.remove('hidden');
    }

    // ── Quản lý nhóm kênh (1:1 Screenshot 7) + Thêm/Sửa nhóm (Screenshot 8) + Gán nhóm (No Prompt!) ──
    let grpModalDraft = [];
    let grpModalSelectedId = '';
    const pendingGroupDeletions = new Map();

    function groupStateScope(state) {
        return JSON.stringify([currentVipUser?.username, state?.agent_id || state?.snapshot?.machine?.agent_id]);
    }

    function applyConfirmedGroupDeletions(state, acknowledge = false) {
        const snap = state?.snapshot;
        const scope = groupStateScope(state);
        const deleted = pendingGroupDeletions.get(scope);
        if (!deleted?.size || !Array.isArray(snap?.groups) || !Array.isArray(snap?.channels)) return state;
        const channelIds = new Set();
        const remainingGroups = new Set(snap.groups.map(group => group.id));
        const remainingChannels = new Set(snap.channels.map(channel => channel.id));
        for (const [id, ids] of deleted) {
            if (acknowledge && state.online !== false && !remainingGroups.has(id) && ids.every(cid => !remainingChannels.has(cid))) {
                deleted.delete(id);
            } else {
                for (const cid of ids) channelIds.add(cid);
            }
        }
        if (!deleted.size) {
            pendingGroupDeletions.delete(scope);
            return state;
        }
        return {
            ...state,
            snapshot: {
                ...snap,
                groups: snap.groups.filter(group => !deleted.has(group.id)),
                channels: snap.channels.filter(channel => !channelIds.has(channel.id)),
            },
        };
    }

    function confirmGroupRemoved(scope, groupId, channelIds) {
        if (!pendingGroupDeletions.has(scope)) pendingGroupDeletions.set(scope, new Map());
        pendingGroupDeletions.get(scope).set(groupId, channelIds);
        if (groupStateScope(latestState) !== scope) return;
        latestState = applyConfirmedGroupDeletions(latestState);
        grpModalDraft = grpModalDraft.filter(group => group.id !== groupId);
        for (const id of channelIds) selectedChannelIds.delete(id);
        renderGroupsModalTable();
        renderAll();
    }

    function renderGroupsModalTable() {
        const snap = latestState?.snapshot || {};
        const tbody = byId('tfGroupsModalTbody');
        if (!tbody) return;
        const chCounts = {};
        (snap.channels || []).forEach((c) => { chCounts[c.group_id || ''] = (chCounts[c.group_id || ''] || 0) + 1; });
        if (!grpModalDraft.length) {
            tbody.innerHTML = `<tr><td colspan="3" class="p-8 text-center text-slate-300">Chưa có nhóm nào. Bấm <b>+ Thêm</b> để tạo nhóm mới.</td></tr>`;
            return;
        }
        if (!grpModalSelectedId || !grpModalDraft.some((g) => g.id === grpModalSelectedId)) {
            grpModalSelectedId = grpModalDraft[0].id;
        }
        tbody.innerHTML = grpModalDraft.map((g) => {
            const sel = g.id === grpModalSelectedId;
            const flag = regionFlagImg(
                g.country_region,
                'w-5 h-3.5',
                '<span class="inline-flex items-center justify-center w-4 h-4 rounded bg-emerald-500 text-white text-[10px] font-black shrink-0">✓</span>',
            );
            const piaLbl = REGION_LABELS[g.default_pia_region || g.country_region || 'none'] || (g.default_pia_region || 'Không chọn');
            const cnt = chCounts[g.id] || 0;
            return `
                <tr data-tf-grp-row="${esc(g.id)}" class="cursor-pointer transition ${sel ? 'bg-[#1778c8] outline outline-2 outline-amber-300 -outline-offset-2 relative z-[2]' : 'hover:brightness-110'}">
                    <td class="py-2.5 px-3 border-b border-r border-sky-300/35 ${sel ? 'bg-[#1778c8]' : 'bg-[#21458e]'}">
                        <div class="flex items-center gap-2.5 font-bold text-[13px] text-white">
                            ${flag}
                            <span class="truncate">${esc(g.name)}</span>
                        </div>
                    </td>
                    <td class="py-2.5 px-2 text-center border-b border-r border-sky-300/35 font-extrabold text-[13px] ${sel ? 'bg-[#1778c8] text-amber-300' : 'bg-[#5a3b96] text-amber-200'}">${cnt}</td>
                    <td class="py-2.5 px-3 text-center border-b border-sky-300/35 font-bold text-[12.5px] text-white ${sel ? 'bg-[#1778c8]' : 'bg-[#116470]'}">${esc(piaLbl)}</td>
                </tr>
            `;
        }).join('');
        tbody.querySelectorAll('tr[data-tf-grp-row]').forEach((tr) => {
            tr.onclick = () => { grpModalSelectedId = tr.getAttribute('data-tf-grp-row'); renderGroupsModalTable(); };
            tr.ondblclick = () => {
                const g = grpModalDraft.find((x) => x.id === tr.getAttribute('data-tf-grp-row'));
                if (g) openGroupFormModal(g);
            };
        });
    }

    function openGroupsModal() {
        const snap = latestState?.snapshot || {};
        grpModalDraft = (snap.groups || []).map((g) => ({ ...g }));
        if (!grpModalSelectedId && grpModalDraft.length) grpModalSelectedId = grpModalDraft[0].id;
        renderGroupsModalTable();
        byId('tfModalGroups').classList.remove('hidden');
    }

    function openGroupFormModal(existing = null, onSaved = null) {
        const snap = latestState?.snapshot || {};
        const regions = snap.pia_regions || [];
        const initCountry = existing?.country_region || 'us-new-york';
        const initPia = existing?.default_pia_region || existing?.country_region || 'us-new-york';
        const countryItemFor = (v) => REGION_COUNTRY_NAMES.find((c) => c.region === v) || { region: v, label: REGION_LABELS[v] || 'Không chọn' };
        showDesktopModal('max-w-[500px]', `
            <div class="rounded-2xl border border-indigo-400/50 p-5 space-y-4 text-xs text-slate-100 shadow-2xl" style="background:linear-gradient(155deg,#1d1452 0%,#1d1d59 55%,#1f235f 100%);">
                <div class="flex items-start justify-between">
                    <div>
                        <div class="text-[11px] font-extrabold text-sky-400 uppercase tracking-wider">NHÓM KÊNH TIKTOK</div>
                        <h3 class="text-2xl font-black text-amber-300 leading-tight mt-0.5">${existing ? 'Sửa nhóm kênh' : 'Thêm nhóm mới'}</h3>
                    </div>
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-white/10 hover:bg-rose-600 text-white font-bold">×</button>
                </div>
                <div class="space-y-1.5">
                    <label class="text-xs font-extrabold text-white block">Tên nhóm *</label>
                    <input id="tfGfName" value="${esc(existing?.name || '')}" placeholder="Ví dụ: Mỹ, Đức Web, Indo Shop..." class="w-full rounded-xl bg-[#27204d]/90 border border-indigo-300/45 focus:border-amber-300 px-3.5 py-2.5 text-sm text-white placeholder-slate-400 outline-none" />
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div class="space-y-1.5">
                        <label class="text-xs font-extrabold text-white block">Quốc gia / biểu tượng</label>
                        <input type="hidden" id="tfGfCountry" value="${esc(initCountry)}" />
                        <button type="button" id="tfGfCountryBtn" class="w-full flex items-center justify-between gap-2 rounded-xl bg-[#182e59] hover:bg-[#1f3b70] border border-sky-400/55 px-3 py-2.5 text-white font-semibold text-xs transition cursor-pointer">
                            <span id="tfGfCountryDisp" class="inline-flex items-center gap-2 min-w-0 truncate"></span>
                            <i class="fa-solid fa-chevron-down text-[10px] text-sky-300 shrink-0"></i>
                        </button>
                    </div>
                    <div class="space-y-1.5">
                        <label class="text-xs font-extrabold text-white block">Server PIA mặc định</label>
                        <input type="hidden" id="tfGfPia" value="${esc(initPia)}" />
                        <button type="button" id="tfGfPiaBtn" class="w-full flex items-center justify-between gap-2 rounded-xl bg-[#162f52] hover:bg-[#1d3e6b] border border-sky-400/55 px-3 py-2.5 text-white font-semibold text-xs transition cursor-pointer">
                            <span id="tfGfPiaDisp" class="inline-flex items-center gap-2 min-w-0 truncate"></span>
                            <i class="fa-solid fa-chevron-down text-[10px] text-sky-300 shrink-0"></i>
                        </button>
                    </div>
                </div>
                <p class="text-[11.5px] text-slate-300 leading-relaxed">Server mặc định sẽ tự gán cho kênh chưa chọn PIA khi đưa kênh vào nhóm. Mỗi kênh vẫn có thể đổi server riêng sau đó.</p>
                <div class="flex justify-end gap-2.5 pt-1">
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-5 py-2.5 rounded-xl bg-indigo-500/80 hover:bg-indigo-500 border border-indigo-300/50 text-white font-semibold text-xs">Hủy</button>
                    <button type="button" id="tfGfSaveBtn" class="px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 border border-teal-300/60 text-white font-semibold text-xs shadow">Lưu nhóm</button>
                </div>
            </div>
        `);
        const syncGfCountry = () => {
            const v = byId('tfGfCountry')?.value || 'none';
            const c = countryItemFor(v);
            const fl = regionFlagImg(v, 'w-5 h-3.5', '<span class="inline-flex items-center justify-center w-4 h-3.5 rounded bg-emerald-500 text-white text-[9px] font-black shrink-0">✓</span>');
            if (byId('tfGfCountryDisp')) byId('tfGfCountryDisp').innerHTML = `${fl}<span class="truncate">${esc(c.label)}</span>`;
        };
        syncGfCountry();
        syncRegionPickerUi('tfGfPia', 'tfGfPiaDisp');
        byId('tfGfCountryBtn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const btn = e.currentTarget;
            const cur = byId('tfGfCountry')?.value || 'none';
            const html = REGION_COUNTRY_NAMES.map((c) => {
                const fl = regionFlagImg(c.region, 'w-5 h-3.5', '<span class="inline-flex items-center justify-center w-4 h-3.5 rounded bg-emerald-500 text-white text-[9px] font-black shrink-0">✓</span>');
                return `<button type="button" data-tf-pk="${esc(c.region)}" class="tf-util-item ${cur === c.region ? 'active' : ''}">${fl}<span>${esc(c.label)}</span></button>`;
            }).join('');
            openCustomDropdown(btn, html, { align: 'center', minWidth: Math.round(btn.getBoundingClientRect().width), key: 'gf:country' });
            byId('tfCustomDropdownMenu')?.querySelectorAll('[data-tf-pk]').forEach((opt) => {
                opt.onclick = (ev) => {
                    ev.stopPropagation();
                    const v = opt.getAttribute('data-tf-pk') || 'none';
                    if (byId('tfGfCountry')) byId('tfGfCountry').value = v;
                    syncGfCountry();
                    if (!existing && byId('tfGfPia')) {
                        byId('tfGfPia').value = v;
                        syncRegionPickerUi('tfGfPia', 'tfGfPiaDisp');
                    }
                    closeFloatingMenus();
                };
            });
        });
        bindRegionPickerBtn('tfGfPiaBtn', 'tfGfPia', 'tfGfPiaDisp');
        byId('tfGfSaveBtn')?.addEventListener('click', async (event) => {
            const name = byId('tfGfName')?.value.trim() || '';
            if (!name) return toast('Vui lòng nhập tên nhóm.', 'warn');
            const saveButton = event.currentTarget;
            saveButton.disabled = true;
            const country_region = byId('tfGfCountry')?.value || 'none';
            const default_pia_region = byId('tfGfPia')?.value || 'none';
            try {
                const result = await withOverlay('Đang lưu nhóm kênh...', name, () => apiCmd('save_group', {
                    id: existing?.id || '',
                    name,
                    country_region,
                    default_pia_region,
                }));
                closeDesktopModal();
                const group = result?.group;
                const snapshot = latestState?.snapshot;
                if (onSaved && group?.id && snapshot) {
                    snapshot.groups = [...(snapshot.groups || []).filter((item) => item.id !== group.id), group];
                    onSaved(group);
                }
                toast(existing ? `Đã cập nhật nhóm "${name}".` : `Đã thêm nhóm "${name}"!`, 'success');
                await refreshState(false);
                if (!byId('tfModalGroups')?.classList.contains('hidden')) openGroupsModal();
            } catch (e) { toast(e.message, 'error'); }
            finally { saveButton.disabled = false; }
        });
    }

    function openAssignGroupModal(channelIds) {
        const snap = latestState?.snapshot || {};
        const groups = snap.groups || [];
        if (!groups.length) return toast('Chưa có nhóm nào để gán.', 'warn');
        const chCounts = {};
        (snap.channels || []).forEach((c) => { chCounts[c.group_id || ''] = (chCounts[c.group_id || ''] || 0) + 1; });
        let pickedId = groups[0].id;
        const renderList = () => {
            const box = byId('tfAssignGrpList');
            if (!box) return;
            box.innerHTML = groups.map((g) => {
                const sel = g.id === pickedId;
                const fl = regionFlagImg(g.country_region, 'w-5 h-3.5', '<span class="inline-flex items-center justify-center w-4 h-4 rounded bg-emerald-500 text-white text-[10px] font-black shrink-0">✓</span>');
                const piaLbl = REGION_LABELS[g.default_pia_region || g.country_region || 'none'] || 'Không chọn';
                return `
                    <button type="button" data-tf-ag-pick="${esc(g.id)}" class="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left transition border-b border-sky-300/25 ${sel ? 'bg-[#1778c8] outline outline-2 outline-amber-300 -outline-offset-2' : 'bg-[#1c3470] hover:bg-[#23438f]'}">
                        <span class="flex items-center gap-2.5 min-w-0 font-extrabold text-sm text-white">
                            ${fl}
                            <span class="truncate">${esc(g.name)}</span>
                        </span>
                        <span class="flex items-center gap-2 shrink-0 text-[11px]">
                            <span class="px-2 py-0.5 rounded bg-purple-900/90 text-amber-200 font-bold">${chCounts[g.id] || 0} kênh</span>
                            <span class="px-2 py-0.5 rounded bg-teal-900/90 text-teal-100 font-semibold">${esc(piaLbl)}</span>
                        </span>
                    </button>
                `;
            }).join('');
            box.querySelectorAll('[data-tf-ag-pick]').forEach((b) => {
                b.onclick = () => { pickedId = b.getAttribute('data-tf-ag-pick'); renderList(); };
            });
        };
        showDesktopModal('max-w-[460px]', `
            <div class="rounded-2xl border border-indigo-400/50 p-5 space-y-3.5 text-xs text-slate-100 shadow-2xl" style="background:linear-gradient(155deg,#1d1452 0%,#1d1d59 55%,#1f235f 100%);">
                <div class="flex items-start justify-between gap-2">
                    <div>
                        <div class="text-[11px] font-extrabold text-sky-400 uppercase tracking-wider">PHÂN NHÓM KÊNH</div>
                        <h3 class="text-xl font-black text-amber-300 mt-0.5">Gán nhóm cho ${channelIds.length} kênh</h3>
                    </div>
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-white/10 hover:bg-rose-600 text-white font-bold">×</button>
                </div>
                <div id="tfAssignGrpList" class="rounded-xl border border-sky-400/50 overflow-hidden max-h-[340px] overflow-y-auto custom-scrollbar"></div>
                <div class="flex justify-end gap-2 pt-1">
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-4 py-2 rounded-xl bg-indigo-600/80 hover:bg-indigo-500 border border-indigo-300/50 text-white font-extrabold text-xs">Hủy</button>
                    <button type="button" id="tfAssignGrpConfirm" class="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 border border-emerald-300/60 text-white font-extrabold text-xs shadow">✅ Gán nhóm</button>
                </div>
            </div>
        `);
        renderList();
        byId('tfAssignGrpConfirm')?.addEventListener('click', async () => {
            const g = groups.find((x) => x.id === pickedId);
            if (!g) return;
            try {
                await withOverlay('Đang gán nhóm...', `${channelIds.length} kênh → ${g.name}`, () => apiCmd('assign_group', { channel_ids: channelIds, group_id: g.id }));
                byId('tfModalCheckResult').classList.add('hidden');
                toast(`Đã gán ${channelIds.length} kênh vào nhóm "${g.name}"!`, 'success');
                refreshState(false);
            } catch (e) { toast(e.message, 'error'); }
        });
    }

    // ── Quản lý Proxy (1:1 Desktop App — Screenshot 11) ──
    let pxModalSelectedId = '';

    function renderProxyModalTable() {
        const snap = latestState?.snapshot || {};
        const proxies = snap.proxies || [];
        const channels = snap.channels || [];
        const usage = {};
        let totalUsedCh = 0;
        channels.forEach((c) => {
            if (c.proxy_id) { usage[c.proxy_id] = (usage[c.proxy_id] || 0) + 1; totalUsedCh++; }
        });
        const hasSel = Boolean(pxModalSelectedId && proxies.some((p) => p.id === pxModalSelectedId));
        if (!hasSel) pxModalSelectedId = '';
        ['tfPxEditBtn', 'tfPxCheckSelBtn', 'tfPxAssignBtn', 'tfPxDelBtn'].forEach((id) => {
            const b = byId(id);
            if (b) b.disabled = !hasSel;
        });
        if (byId('tfProxyFooterInfo')) {
            byId('tfProxyFooterInfo').textContent = `${proxies.length} Proxy · ${totalUsedCh} kênh đang dùng`;
        }
        const tbody = byId('tfProxyModalTbody');
        if (!tbody) return;
        if (!proxies.length) {
            tbody.innerHTML = `<tr><td colspan="8" class="py-16 text-center text-slate-400">Chưa có Proxy nào. Bấm <b>+ Thêm</b> hoặc <b>⬇ Nhập hàng loạt</b> để thêm Proxy.</td></tr>`;
            return;
        }
        tbody.innerHTML = proxies.map((p) => {
            const sel = p.id === pxModalSelectedId;
            const proto = String(p.protocol || 'http').toUpperCase();
            const ipDisp = p.host && p.port ? `${p.host}:${p.port}` : (p.raw || p.label || p.id);
            const cc = String(p.country || p.country_code || '').trim();
            const locTxt = [cc, p.region || p.city].filter(Boolean).join(' · ') || '—';
            const locFlag = cc ? regionFlagImg(cc, 'w-4 h-3', '') : '';
            const pingTxt = Number(p.ping_ms || 0) > 0 ? `${p.ping_ms} ms` : '—';
            const st = String(p.status || 'Chưa check');
            const stCls = (st === 'Sống' || st === 'live') ? 'text-emerald-300 bg-emerald-950/80 border-emerald-500/50'
                : ((st === 'Lỗi' || st === 'dead') ? 'text-rose-300 bg-rose-950/80 border-rose-500/50' : 'text-slate-300 bg-slate-800 border-slate-600');
            const used = usage[p.id] || 0;
            return `
                <tr data-tf-px-row="${esc(p.id)}" class="cursor-pointer transition ${sel ? 'bg-[#1e4a8a] text-white' : 'hover:bg-slate-800/70 text-slate-200'}">
                    <td class="py-2 px-2.5 text-center border-r border-slate-700/60 font-extrabold text-sky-300">${esc(proto)}</td>
                    <td class="py-2 px-2.5 text-center border-r border-slate-700/60 font-mono text-[11px]">${esc(p.username || '—')}</td>
                    <td class="py-2 px-2.5 text-center border-r border-slate-700/60 font-mono text-[11px]">${p.password ? '••••••' : '—'}</td>
                    <td class="py-2 px-2.5 text-center border-r border-slate-700/60 font-mono text-[11px] font-bold text-amber-200">${esc(ipDisp)}${p.public_ip && p.public_ip !== p.host ? `<div class="text-[10px] text-cyan-300">Exit: ${esc(p.public_ip)}</div>` : ''}</td>
                    <td class="py-2 px-2.5 text-center border-r border-slate-700/60"><span class="inline-flex items-center gap-1.5">${locFlag}<span>${esc(locTxt)}</span></span></td>
                    <td class="py-2 px-2.5 text-center border-r border-slate-700/60 font-mono font-bold ${Number(p.ping_ms || 0) > 0 ? 'text-emerald-300' : 'text-slate-400'}">${esc(pingTxt)}</td>
                    <td class="py-2 px-2.5 text-center border-r border-slate-700/60"><span class="px-2 py-0.5 rounded border text-[10.5px] font-bold ${stCls}">${esc(st)}</span></td>
                    <td class="py-2 px-2.5 text-center font-extrabold ${used > 0 ? 'text-amber-300' : 'text-slate-400'}">${used}</td>
                </tr>
            `;
        }).join('');
        tbody.querySelectorAll('tr[data-tf-px-row]').forEach((tr) => {
            tr.onclick = () => { pxModalSelectedId = tr.getAttribute('data-tf-px-row'); renderProxyModalTable(); };
            tr.ondblclick = () => {
                const p = proxies.find((x) => x.id === tr.getAttribute('data-tf-px-row'));
                if (p) openProxyFormModal(p);
            };
        });
    }

    function openProxyFormModal(existing = null) {
        showDesktopModal('max-w-[460px]', `
            <div class="rounded-2xl border border-indigo-400/50 bg-[#1a2236] p-5 space-y-3.5 text-xs text-slate-200 shadow-2xl">
                <div class="flex items-center justify-between border-b border-slate-700 pb-2.5">
                    <h3 class="text-base font-black text-amber-300">${existing ? '✏️ Sửa Proxy' : '➕ Thêm Proxy mới'}</h3>
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-slate-800 hover:bg-rose-600 text-white font-bold">×</button>
                </div>
                <div class="grid grid-cols-3 gap-2.5">
                    <label class="space-y-1">
                        <span class="text-sky-300 font-bold">Loại</span>
                        <select id="tfPxfProto" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-2.5 py-2 text-white font-bold">
                            <option value="http" ${(!existing || existing.protocol === 'http') ? 'selected' : ''}>HTTP</option>
                            <option value="https" ${existing?.protocol === 'https' ? 'selected' : ''}>HTTPS</option>
                            <option value="socks5" ${existing?.protocol === 'socks5' ? 'selected' : ''}>SOCKS5</option>
                        </select>
                    </label>
                    <label class="space-y-1 col-span-2">
                        <span class="text-sky-300 font-bold">IP / Host *</span>
                        <input id="tfPxfHost" value="${esc(existing?.host || '')}" placeholder="123.45.67.89" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white font-mono" />
                    </label>
                </div>
                <div class="grid grid-cols-3 gap-2.5">
                    <label class="space-y-1">
                        <span class="text-sky-300 font-bold">Port *</span>
                        <input id="tfPxfPort" type="number" value="${esc(existing?.port || '')}" placeholder="8080" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white font-mono" />
                    </label>
                    <label class="space-y-1">
                        <span class="text-sky-300 font-bold">Tài khoản</span>
                        <input id="tfPxfUser" value="${esc(existing?.username || '')}" placeholder="user" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white font-mono" />
                    </label>
                    <label class="space-y-1">
                        <span class="text-sky-300 font-bold">Mật khẩu</span>
                        <input id="tfPxfPass" value="${esc(existing?.password || '')}" placeholder="pass" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-white font-mono" />
                    </label>
                </div>
                <div class="flex justify-end gap-2 pt-2 border-t border-slate-700">
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-white font-bold">Hủy</button>
                    <button type="button" id="tfPxfSaveBtn" class="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold">Lưu Proxy</button>
                </div>
            </div>
        `);
        byId('tfPxfSaveBtn')?.addEventListener('click', async () => {
            const host = byId('tfPxfHost')?.value.trim() || '';
            const port = Number(byId('tfPxfPort')?.value || 0);
            if (!host || !port) return toast('Nhập đầy đủ IP/Host và Port.', 'warn');
            const payload = {
                protocol: byId('tfPxfProto')?.value || 'http',
                host,
                port,
                username: byId('tfPxfUser')?.value.trim() || '',
                password: byId('tfPxfPass')?.value || '',
            };
            try {
                if (existing) {
                    await apiCmd('update_proxy', { proxy_id: existing.id, ...payload });
                    toast('Đã cập nhật Proxy!', 'success');
                } else {
                    await apiCmd('save_proxy', payload);
                    toast('Đã thêm Proxy mới!', 'success');
                }
                byId('tfModalCheckResult').classList.add('hidden');
                await refreshState(false);
                renderProxyModalTable();
            } catch (e) { toast(e.message, 'error'); }
        });
    }

    function openProxyBulkModal() {
        showDesktopModal('max-w-[540px]', `
            <div class="rounded-2xl border border-sky-400/50 bg-[#1a2236] p-5 space-y-3.5 text-xs text-slate-200 shadow-2xl">
                <div class="flex items-center justify-between border-b border-slate-700 pb-2.5">
                    <h3 class="text-base font-black text-amber-300">⬇ Nhập Proxy hàng loạt</h3>
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-slate-800 hover:bg-rose-600 text-white font-bold">×</button>
                </div>
                <div class="flex items-center gap-3">
                    <span class="text-sky-300 font-bold">Loại mặc định:</span>
                    <select id="tfPxBulkProto" class="rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-white font-bold">
                        <option value="http">HTTP</option>
                        <option value="socks5">SOCKS5</option>
                    </select>
                </div>
                <textarea id="tfPxBulkInput" rows="7" placeholder="Mỗi dòng 1 proxy:&#10;ip:port:user:pass&#10;socks5://user:pass@ip:port&#10;http://ip:port" class="w-full rounded-xl bg-slate-950 border border-slate-700 p-3 font-mono text-white outline-none"></textarea>
                <div class="flex justify-end gap-2">
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-4 py-2 rounded-xl bg-slate-700 text-white font-bold">Hủy</button>
                    <button type="button" id="tfPxBulkSaveBtn" class="px-5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-extrabold">⬇ Nhập vào danh sách</button>
                </div>
            </div>
        `);
        byId('tfPxBulkSaveBtn')?.addEventListener('click', async () => {
            const txt = byId('tfPxBulkInput')?.value.trim() || '';
            if (!txt) return toast('Hãy dán danh sách proxy trước.', 'warn');
            try {
                const r = await apiCmd('save_proxy', { proxies_text: txt, protocol: byId('tfPxBulkProto')?.value || 'http' });
                byId('tfModalCheckResult').classList.add('hidden');
                toast(`Đã nhập ${r.added} proxy mới!`, r.added > 0 ? 'success' : 'warn');
                await refreshState(false);
                renderProxyModalTable();
            } catch (e) { toast(e.message, 'error'); }
        });
    }

    function openProxyModal() {
        renderProxyModalTable();
        byId('tfModalProxy').classList.remove('hidden');
    }

    async function openDirBrowser(startPath, selectFile, cb) {
        dirBrowserCallback = cb;
        dirBrowserSelectFile = Boolean(selectFile);
        byId('tfDirTitle').textContent = selectFile ? 'Chọn 1 video để Render thử' : 'Duyệt thư mục trên máy chủ';
        byId('tfDirChoose').classList.toggle('hidden', Boolean(selectFile));
        byId('tfModalDir').classList.remove('hidden');
        await loadDir(startPath || '');
    }

    async function loadDir(path) {
        const list = byId('tfDirList');
        list.innerHTML = '<div class="p-4 text-slate-400">Đang đọc…</div>';
        try {
            const res = await apiCmd('list_dir', { path });
            dirBrowserCurrentPath = res.path || '';
            byId('tfDirPath').value = dirBrowserCurrentPath;
            byId('tfDirUp').dataset.parent = res.parent || '';
            byId('tfDirHint').textContent = res.path ? `Có ${res.video_count || 0} video` : 'Chọn ổ đĩa';
            const html = [];
            (res.entries || []).forEach((e) => html.push(`<button type="button" data-d-open="${esc(e.path)}" class="w-full text-left px-3 py-2 hover:bg-slate-800 text-amber-200 font-bold">📁 ${esc(e.name)}</button>`));
            (res.videos || []).forEach((v) => {
                if (dirBrowserSelectFile) html.push(`<button type="button" data-f-pick="${esc(v.path)}" class="w-full text-left px-3 py-2 hover:bg-emerald-950 text-emerald-300 flex justify-between"><span>🎬 ${esc(v.name)}</span><span class="font-mono text-[10px]">${v.size_mb} MB</span></button>`);
                else html.push(`<div class="px-3 py-1.5 text-slate-400 flex justify-between text-[11px]"><span>🎬 ${esc(v.name)}</span><span>${v.size_mb} MB</span></div>`);
            });
            list.innerHTML = html.join('') || '<div class="p-4 text-slate-500">Thư mục trống.</div>';
            list.querySelectorAll('[data-d-open]').forEach((b) => { b.onclick = () => loadDir(b.getAttribute('data-d-open')); });
            list.querySelectorAll('[data-f-pick]').forEach((b) => { b.onclick = () => { byId('tfModalDir').classList.add('hidden'); if (dirBrowserCallback) dirBrowserCallback(b.getAttribute('data-f-pick')); }; });
        } catch (e) { list.innerHTML = `<div class="p-4 text-rose-300">${esc(e.message)}</div>`; }
    }

    async function runStartChannels(ids, forceRender = undefined, { fromMonitor = false } = {}) {
        if (!ids.length) return toast('Chưa có kênh nào để chạy.', 'warn');
        try {
            const overrides = {};
            if (forceRender !== undefined) overrides.render_before_upload = forceRender;
            const res = await apiCmd('start_channels', { channel_ids: ids, overrides });
            const qn = (res.queued || []).length;
            const sk = (res.skipped || []).length;
            toast(`Đã chạy ${qn} kênh${sk ? ` (bỏ qua ${sk}: ${res.skipped[0].reason})` : ''}.`, qn > 0 ? 'success' : 'warn');
            if (!fromMonitor) openFolderMonitorAfterStart(res);
            refreshState(false);
        } catch (e) { toast(e.message, 'error'); }
    }

    function targetChannelIdsForAction(fallbackAll = false) {
        const scopedSet = new Set(getScopedChannels(latestState?.snapshot).map((c) => c.id));
        const picked = Array.from(scopedSet).filter((id) => selectedChannelIds.has(id));
        if (picked.length > 0) return picked;
        if (fallbackAll) return Array.from(scopedSet);
        return [];
    }

    // ── Event Wiring ────────────────────────────────────────────────────
    document.querySelectorAll('[data-tf-nav]').forEach((b) => {
        b.onclick = () => switchLeftNav(b.getAttribute('data-tf-nav'));
    });
    if (activeNav && activeNav !== 'dashboard') switchLeftNav(activeNav);
    const youtubeToolbar = byId('tfYoutubeToolbar');
    youtubeToolbar?.addEventListener('click', (e) => {
        if (e.target.closest('[data-tf-act], [data-tf-check], #tfYtOpenEditorBtn, #tfYtQuickPresetBtn')) {
            const menu = e.target.closest('details');
            if (menu) menu.open = false;
        }
    });
    document.addEventListener('click', (e) => {
        if (e.target.closest('#tfYoutubeToolbar details, #tfUtilitiesMenu, #tfCustomDropdownMenu')) return;
        youtubeToolbar?.querySelectorAll('details[open]').forEach((menu) => { menu.open = false; });
    });
    youtubeToolbar?.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        const menu = e.target.closest('details[open]');
        if (!menu) return;
        menu.open = false;
        menu.querySelector('summary')?.focus();
    });
    byId('tfYtSelectAll')?.addEventListener('click', () => {
        const tbody = byId('tfYtTbody');
        if (!tbody) return;
        const ids = Array.from(tbody.querySelectorAll('[data-tf-yt-row]'), (row) => row.dataset.tfYtRow);
        const allSelected = ids.every((id) => selectedChannelIds.has(id));
        ids.forEach((id) => allSelected ? selectedChannelIds.delete(id) : selectedChannelIds.add(id));
        syncSelectedRowsVisual(tbody, 'data-tf-yt-row');
    });
    byId('tfSidebarMonitorBtn')?.addEventListener('click', () => {
        const ids = targetChannelIdsForAction();
        openUploadMonitorModal(ids[0], [], ids.length ? ids : null);
    });
    byId('tfBannerDownloadBat')?.addEventListener('click', downloadBatInstaller);
    for (const [buttonId, componentId, label] of [
        ['tfSetupInstallBrowser', 'chromium', 'Chromium và ChromeDriver'],
        ['tfSetupInstallFfmpeg', 'ffmpeg', 'FFmpeg và FFprobe'],
    ]) byId(buttonId)?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
            await apiCmd('install_component', { component_id: componentId });
            toast(`Đang tải ${label} trên máy đã chọn…`, 'info');
            await refreshState();
        } catch (error) {
            button.disabled = false;
            toast(error.message, 'error');
        }
    });
    byId('tfSetDownloadBat')?.addEventListener('click', downloadBatInstaller);

    byId('tfTopPiaBtn')?.addEventListener('click', openProxyModal);
    let autoLoginTargetIds = [];
    let autoLoginStarting = false;

    function renderAutoLoginAccountCount() {
        const accounts = byId('tfAlChannelList').querySelectorAll('.tf-al-chk');
        const selected = Array.from(accounts).filter((account) => account.checked).length;
        byId('tfAlAccountCount').textContent = `Đã chọn ${selected}/${accounts.length} tài khoản`;
    }

    function renderAutoLoginModalState() {
        const modal = byId('tfModalAutoLogin');
        if (!modal || modal.classList.contains('hidden')) return;
        const snap = latestState?.snapshot || {};
        const al = snap.auto_login || {};
        const banner = byId('tfAlStatusBanner');
        const running = Boolean(al.running);
        const manualOnly = snap.components?.some(c => c.id === 'chromium' && c.required === true);
        const methodHint = byId('tfAlMethodHint');
        if (methodHint) methodHint.textContent = manualOnly
            ? 'Máy này dùng Fingerprint Chromium. Bấm Mở Chrome đăng nhập tay để tiếp tục.'
            : 'Tự động đăng nhập TikTok bằng thông tin đã lưu. OAuth2 chỉ dùng để đọc mã xác minh TikTok khi cần.';
        const stopBtn = byId('tfAlStopBtn');
        if (stopBtn) {
            stopBtn.style.display = running ? '' : 'none';
            stopBtn.disabled = !running;
        }
        const startBtn = byId('tfAlStartBtn');
        if (startBtn) {
            startBtn.disabled = autoLoginStarting || running || Boolean(manualOnly);
            startBtn.title = manualOnly
                ? 'Máy này dùng Fingerprint Chromium. Chọn Mở Chrome đăng nhập tay.'
                : 'Dùng OAuth2 đã lưu để đọc mã TikTok khi cần.';
        }
        if (banner) {
            const show = running || (al.total > 0 && al.message);
            banner.classList.toggle('hidden', !show);
            if (show) {
                byId('tfAlStatusMsg').textContent = al.message || 'Đang chạy Auto Login…';
                byId('tfAlProgressTxt').textContent = `${al.completed || 0}/${al.total || 0} (OK: ${al.succeeded || 0}, Lỗi: ${al.failed || 0})`;
                const pct = al.total ? Math.round(((al.completed || 0) / al.total) * 100) : 0;
                byId('tfAlProgressBar').style.width = `${Math.max(running ? 10 : 0, pct)}%`;
            }
        }
        const rbox = byId('tfAlResultsBox');
        if (rbox) {
            const items = al.results || [];
            rbox.classList.toggle('hidden', !items.length);
            rbox.innerHTML = items.map((r) => `<div class="${r.success ? 'text-emerald-300' : 'text-rose-400'}">${r.success ? '✅' : '❌'} ${esc(r.username)}: ${esc(r.success ? 'Đăng nhập thành công' : (r.error || 'Thất bại'))}</div>`).join('');
        }
    }

    function openAutoLoginModal() {
        const snap = latestState?.snapshot || {};
        autoLoginTargetIds = targetChannelIdsForAction(true);
        if (!autoLoginTargetIds.length) return toast('Chưa có kênh để đăng nhập.', 'warn');
        const chMap = Object.fromEntries((snap.channels || []).map((c) => [c.id, c]));
        const list = byId('tfAlChannelList');
        if (list) {
            list.innerHTML = autoLoginTargetIds.map((cid) => {
                const c = chMap[cid];
                if (!c) return '';
                const tags = [];
                if (c.has_password) tags.push('<span class="px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300">Pass TikTok</span>');
                if (c.has_outlook_oauth) tags.push('<span class="px-1.5 py-0.5 rounded bg-sky-950 text-sky-300">Outlook OAuth2</span>');
                if (c.has_totp) tags.push('<span class="px-1.5 py-0.5 rounded bg-purple-950 text-purple-300">2FA</span>');
                if (!tags.length) tags.push('<span class="px-1.5 py-0.5 rounded bg-amber-950 text-amber-300">Chưa có Pass/OAuth2</span>');
                return `
                    <label class="px-3 py-2 flex items-center justify-between gap-2 cursor-pointer hover:bg-slate-900">
                        <span class="flex items-center gap-2 min-w-0">
                            <input type="checkbox" class="tf-al-chk accent-indigo-500" value="${esc(c.id)}" checked />
                            <b class="text-amber-300 truncate">${esc(c.username)}</b>
                            <span class="text-slate-400 truncate">${esc(c.email || '')}</span>
                        </span>
                        <span class="flex items-center gap-1 text-[10px] font-bold shrink-0">${tags.join('')}</span>
                    </label>
                `;
            }).join('');
        }
        renderAutoLoginAccountCount();
        byId('tfModalAutoLogin').classList.remove('hidden');
        renderAutoLoginModalState();
    }

    byId('tfAlChannelList')?.addEventListener('change', renderAutoLoginAccountCount);
    byId('tfTopLoginBtn')?.addEventListener('click', openAutoLoginModal);
    byId('tfAlManualOpenBtn')?.addEventListener('click', async () => {
        const checked = Array.from(document.querySelectorAll('.tf-al-chk:checked')).map((x) => x.value);
        const cid = checked[0] || autoLoginTargetIds[0];
        if (!cid) return;
        try {
            toast('Đang mở trang đăng nhập TikTok trên máy chạy Web Agent…', 'info');
            await apiCmd('open_browser', { channel_id: cid, target_url: 'https://www.tiktok.com/login' }, 45);
            toast('Đã mở trình duyệt để đăng nhập TikTok.', 'success');
            byId('tfModalAutoLogin').classList.add('hidden');
            await refreshState(false);
        } catch (e) { toast(e.message, 'error'); }
    });
    byId('tfAlStartBtn')?.addEventListener('click', async () => {
        if (autoLoginStarting) return;
        const ids = Array.from(document.querySelectorAll('.tf-al-chk:checked')).map((x) => x.value);
        if (!ids.length) return toast('Hãy tích chọn ít nhất 1 tài khoản.', 'warn');
        autoLoginStarting = true;
        renderAutoLoginModalState();
        try {
            const r = await apiCmd('auto_login', {
                channel_ids: ids,
                visible_browser: false,
            }, 30);
            toast(`Đã khởi chạy Auto Login cho ${r.queued} tài khoản!`, 'success');
            const loginIds = (r.channel_ids || ids).filter((id) => ids.includes(id));
            byId('tfModalAutoLogin').classList.add('hidden');
            openUploadMonitorModal(loginIds[0], loginIds);
        } catch (e) { toast(e.message, 'error'); }
        finally {
            autoLoginStarting = false;
            renderAutoLoginModalState();
        }
    });
    byId('tfAlStopBtn')?.addEventListener('click', () => {
        if (!latestState?.snapshot?.auto_login?.running) return;
        apiCmd('stop_auto_login').then(() => {
            toast('Đã gửi lệnh dừng Auto Login.', 'warn');
            refreshState(false);
        }).catch((e) => toast(e.message, 'error'));
    });
    byId('tfTopRunGroupBtn')?.addEventListener('click', async () => {
        const activeRun = (latestState?.snapshot?.active_upload_ids || []).length;
        if (activeRun > 0) {
            await apiCmd('stop_all');
            toast('Đã gửi lệnh dừng toàn bộ.', 'warn');
            return refreshState(false);
        }
        const picked = selectedChannelIds.size ? targetChannelIdsForAction(false) : [];
        const ids = picked.length
            ? picked
            : channelsInGroup(latestState?.snapshot).map(ch => ch.id);
        if (!ids.length) return toast('Nhóm hiện tại chưa có kênh nào để chạy!', 'warn');
        const groupLabel = (byId('tfDashGroupText')?.textContent || 'Tất cả').trim();
        const scopeDesc = picked.length
            ? `<b class="text-amber-300">${ids.length} kênh đã chọn</b>`
            : `toàn bộ <b class="text-amber-300">${ids.length} kênh</b> trong nhóm <b class="text-cyan-300">${esc(groupLabel)}</b>`;
        showDesktopModal('max-w-[440px]', `
            <div class="rounded-2xl border border-amber-400/45 bg-[#121622] p-5 space-y-4 text-xs text-slate-200 shadow-2xl">
                <div class="flex items-center justify-between gap-3">
                    <div class="flex items-center gap-2.5">
                        <div class="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-400/50 flex items-center justify-center text-amber-300 text-base">▶</div>
                        <h3 class="text-base font-black text-white">Xác nhận Chạy Nhóm</h3>
                    </div>
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-slate-800 hover:bg-rose-600 text-white font-bold">×</button>
                </div>
                <p class="text-[13px] text-slate-200 leading-relaxed">
                    Xác nhận bắt đầu chạy upload cho ${scopeDesc}?
                </p>
                <div class="flex items-center justify-end gap-2.5 pt-1">
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 hover:brightness-125 hover:scale-105 hover:shadow-lg hover:shadow-slate-500/30 active:scale-95 border border-slate-500 hover:border-slate-300 text-white font-bold text-xs transition-all duration-150 cursor-pointer">Hủy</button>
                    <button type="button" id="tfConfirmRunGroupBtn" class="px-4 py-2 rounded-xl bg-gradient-to-r from-[#f97316] to-[#f59e0b] hover:brightness-125 hover:scale-105 hover:shadow-xl hover:shadow-amber-500/45 active:scale-95 border border-amber-200/80 hover:border-white text-white font-extrabold text-xs shadow transition-all duration-150 cursor-pointer">▶ Xác nhận Chạy</button>
                </div>
            </div>
        `);
        const okBtn = byId('tfConfirmRunGroupBtn');
        if (okBtn) {
            okBtn.onclick = async () => {
                byId('tfModalCheckResult')?.classList.add('hidden');
                try {
                    await runStartChannels(ids);
                } catch (e) {
                    toast(e.message, 'error');
                }
            };
        }
    });

    function selectUploaderGroup(groupId) {
        selectedGroupId = groupId;
        uploaderGroupPreference('selected-group', groupStateScope(latestState), groupId);
        selectedChannelIds.clear();
    }

    function openGroupDropdownMenu(btn) {
        const snap = latestState?.snapshot || {};
        const groups = snap.groups || [];
        const allCh = snap.channels || [];
        const grpCounts = {};
        allCh.forEach((c) => { grpCounts[c.group_id || ''] = (grpCounts[c.group_id || ''] || 0) + 1; });
        const items = [
            `<button type="button" data-tf-pick-grp="all" class="tf-util-item ${(!selectedGroupId || selectedGroupId === 'all') ? 'active' : ''}"><i class="fa-solid fa-globe text-sky-300 w-4 text-center"></i><span>Tất cả · ${allCh.length}</span></button>`,
            `<button type="button" data-tf-pick-grp="${ungroupedFilter}" class="tf-util-item ${selectedGroupId === ungroupedFilter ? 'active' : ''}"><i class="fa-solid fa-folder-open text-amber-300 w-4 text-center"></i><span>Chưa phân nhóm · ${channelsInGroup(snap, ungroupedFilter).length}</span></button>`,
        ].concat(groups.map((g) => {
            const fl = regionFlagImg(g.country_region, 'w-4 h-3', '<span class="inline-flex items-center justify-center w-4 h-3.5 rounded bg-emerald-500 text-white text-[9px] font-black shrink-0">✓</span>');
            const active = selectedGroupId === g.id;
            return `<button type="button" data-tf-pick-grp="${esc(g.id)}" class="tf-util-item ${active ? 'active' : ''}">${fl}<span>${esc(g.name)} · ${grpCounts[g.id] || 0}</span></button>`;
        })).join('');
        openCustomDropdown(btn, items, { align: 'center', minWidth: 136 });
        byId('tfCustomDropdownMenu')?.querySelectorAll('[data-tf-pick-grp]').forEach((opt) => {
            opt.onclick = (ev) => {
                ev.stopPropagation();
                selectUploaderGroup(opt.getAttribute('data-tf-pick-grp') || 'all');
                closeFloatingMenus();
                renderAll();
            };
        });
    }
    ['tfDashGroupBtn', 'tfStatsGroupBtn', 'tfYtGroupBtn'].forEach((id) => {
        byId(id)?.addEventListener('click', (e) => { e.stopPropagation(); openGroupDropdownMenu(e.currentTarget); });
    });
    byId('tfDashSearch')?.addEventListener('input', (e) => { searchQuery = e.target.value || ''; renderAll(); });

    function syncUploadCheckboxes(snap = latestState?.snapshot) {
        const settings = snap?.run_settings || {};
        for (const [key, ids] of Object.entries(uploadCheckboxes)) {
            const edit = uploadSettingEdits.get(key);
            const value = key === 'open_folder_upload_monitor' ? folderMonitorEnabled(snap) : edit?.value ?? Boolean(settings[key] ?? true);
            for (const id of ids) {
                const input = byId(id);
                if (input) {
                    input.checked = value;
                    input.disabled = Boolean(edit?.saving);
                }
            }
        }
    }

    async function saveUploadCheckbox(key, value) {
        const edit = { value, saving: true };
        uploadSettingEdits.set(key, edit);
        syncUploadCheckboxes();
        try {
            const result = await apiCmd('update_run_settings', { [key]: value });
            edit.rev = result?.rev;
            edit.expires = Date.now() + 15000;
            edit.saving = false;
            if (key === 'open_folder_upload_monitor') localStorage.setItem('tf_open_folder_upload_monitor:' + workspaceOwner, String(value));
            if (latestState?.snapshot?.run_settings) latestState.snapshot.run_settings[key] = value;
        } catch (error) {
            uploadSettingEdits.delete(key);
            toast(error.message, 'error');
        } finally {
            syncUploadCheckboxes();
        }
    }

    for (const [key, [id]] of Object.entries(uploadCheckboxes)) {
        byId(id)?.addEventListener('change', (event) => saveUploadCheckbox(key, event.target.checked));
    }
    byId('tfSelParallelBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const btn = e.currentTarget;
        const curVal = Number(btn.getAttribute('data-val') || 4);
        const html = [1, 2, 3, 4].map((n) => `<button type="button" data-tf-pick-par="${n}" class="tf-util-item justify-center ${n === curVal ? 'active' : ''}"><span>${n} luồng</span></button>`).join('');
        openCustomDropdown(btn, html, { align: 'center', minWidth: 100 });
        byId('tfCustomDropdownMenu')?.querySelectorAll('[data-tf-pick-par]').forEach((opt) => {
            opt.onclick = (ev) => {
                ev.stopPropagation();
                const val = opt.getAttribute('data-tf-pick-par') || '4';
                btn.setAttribute('data-val', val);
                if (byId('tfSelParallelText')) byId('tfSelParallelText').textContent = `${val} luồng`;
                closeFloatingMenus();
                apiCmd('update_run_settings', { parallel_profiles: Number(val) }).catch((e) => toast(e.message, 'error'));
            };
        });
    });

    // Toolbar actions
    document.querySelectorAll('[data-tf-act]').forEach((b) => {
        b.onclick = async (event) => {
            const act = b.getAttribute('data-tf-act');
            if (act === 'add_account') {
                event.stopPropagation();
                openCustomDropdown(b, `
                    <button type="button" data-tf-add-mode="single" class="tf-util-item"><span>➕ Thêm 1 kênh</span></button>
                    <button type="button" data-tf-add-mode="bulk" class="tf-util-item"><span>📋 Thêm hàng loạt</span></button>
                `, { align: 'left', minWidth: 160 });
                if (customDropKey !== b.id) return;
                b.setAttribute('aria-expanded', 'true');
                byId('tfCustomDropdownMenu').querySelectorAll('[data-tf-add-mode]').forEach((option) => {
                    option.onclick = () => {
                        closeFloatingMenus();
                        openAccountModal('', option.dataset.tfAddMode);
                    };
                });
                return;
            }
            if (act === 'manage_groups') return openGroupsModal();
            if (act === 'manage_proxy') return openProxyModal();
            if (act === 'assign_group') {
                const ids = targetChannelIdsForAction();
                if (!ids.length) return toast('Chọn ít nhất 1 kênh trước.', 'warn');
                return openAssignGroupModal(ids);
            }
            if (act === 'assign_folder') {
                const ids = targetChannelIdsForAction();
                if (!ids.length) return toast('Chọn ít nhất 1 kênh trước.', 'warn');
                return openAssignFolderModal(ids);
            }
            if (act === 'export_txt') {
                const ids = targetChannelIdsForAction();
                if (!ids.length) return toast('Chưa có kênh nào để xuất.', 'warn');
                try {
                    const r = await withOverlay('Đang chuẩn bị dữ liệu xuất...', `${ids.length} tài khoản`, () => apiCmd('export_txt', { channel_ids: ids }, 20));
                    const records = r.records || [];
                    const chips = [
                        { k: 'ID', bg: 'bg-teal-600 hover:bg-teal-500 border-teal-300/60' },
                        { k: 'Pass', bg: 'bg-orange-600 hover:bg-orange-500 border-amber-300/60' },
                        { k: 'Email', bg: 'bg-blue-600 hover:bg-blue-500 border-sky-300/60' },
                        { k: 'PassMail', bg: 'bg-purple-600 hover:bg-purple-500 border-purple-300/60' },
                        { k: 'MailKP', label: 'Mail KP', bg: 'bg-indigo-600 hover:bg-indigo-500 border-indigo-300/60' },
                        { k: 'OAuth2', bg: 'bg-pink-600 hover:bg-pink-500 border-pink-300/60' },
                        { k: 'Cookie', bg: 'bg-emerald-600 hover:bg-emerald-500 border-emerald-300/60' },
                    ];
                    showDesktopModal('max-w-2xl', `
                        <div class="rounded-2xl border border-indigo-400/40 p-5 space-y-4 text-xs text-slate-200 shadow-2xl" style="background:linear-gradient(155deg,#20175c 0%,#19255a 55%,#143c5e 100%);">
                            <div class="flex items-center justify-between">
                                <div class="text-base font-black text-sky-300 flex items-center gap-2">
                                    <span>📤 XUẤT THÔNG TIN TÀI KHOẢN</span>
                                    <span class="text-emerald-300 font-bold text-sm">(${records.length} tài khoản)</span>
                                </div>
                                <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-white/10 hover:bg-rose-600 text-white font-bold">×</button>
                            </div>
                            <div class="rounded-xl border border-sky-400/40 bg-white/5 p-3.5 space-y-3">
                                <div class="text-amber-200 font-bold">Cấu hình định dạng xuất</div>
                                <div class="flex items-center gap-3">
                                    <span class="w-20 text-slate-200 font-semibold shrink-0">Định dạng:</span>
                                    <input id="tfExpFmtInput" placeholder="Nhấp các nút bên dưới để tạo định dạng, ví dụ: ID|Pass|Cookie..." class="flex-1 rounded-xl bg-[#272048]/90 border border-sky-400/45 px-3 py-2 text-white font-mono text-xs outline-none" />
                                </div>
                                <div class="flex items-center gap-2 flex-wrap">
                                    <span class="w-20 text-slate-200 font-semibold shrink-0">Chèn nhanh:</span>
                                    <div class="flex-1 grid grid-cols-3 sm:grid-cols-7 gap-2">
                                        ${chips.map((c) => `<button type="button" data-tf-exp-chip="${c.k}" class="py-2 px-2 rounded-xl border font-extrabold text-white text-xs shadow transition active:scale-95 ${c.bg}">${c.label || c.k}</button>`).join('')}
                                    </div>
                                </div>
                            </div>
                            <div class="rounded-xl border border-sky-400/40 bg-white/5 p-3.5 space-y-2">
                                <div class="text-amber-200 font-bold">Xem trước kết quả</div>
                                <textarea id="tfExpPreview" readonly rows="10" placeholder="(Hãy chọn các trường bằng nút Chèn nhanh để xem trước kết quả.)" class="w-full rounded-xl bg-[#1a2954]/85 border border-sky-400/30 p-3 font-mono text-[11px] text-slate-100 placeholder-slate-400 outline-none"></textarea>
                            </div>
                            <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                                <div class="flex items-center gap-2.5">
                                    <button type="button" id="tfExpDownloadBtn" class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 hover:brightness-110 text-white font-extrabold text-xs flex items-center gap-1.5 shadow"><i class="fa-solid fa-upload"></i><span>Xuất ra file TXT</span></button>
                                    <button type="button" id="tfExpCopyBtn" class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-500 to-purple-500 hover:brightness-110 text-white font-extrabold text-xs flex items-center gap-1.5 shadow"><i class="fa-regular fa-clipboard"></i><span>Sao chép tất cả</span></button>
                                </div>
                                <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-6 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white font-extrabold text-xs shadow">Đóng</button>
                            </div>
                        </div>
                    `);
                    const updatePreview = () => {
                        const fmt = (byId('tfExpFmtInput')?.value || '').trim();
                        if (!fmt) { if (byId('tfExpPreview')) byId('tfExpPreview').value = ''; return; }
                        const fields = fmt.split('|').map((s) => s.trim()).filter(Boolean);
                        const lines = records.map((rec) => fields.map((f) => rec[f] ?? '').join('|'));
                        if (byId('tfExpPreview')) byId('tfExpPreview').value = lines.join('\n');
                    };
                    byId('tfExpFmtInput')?.addEventListener('input', updatePreview);
                    document.querySelectorAll('[data-tf-exp-chip]').forEach((chip) => {
                        chip.onclick = () => {
                            const k = chip.getAttribute('data-tf-exp-chip');
                            const inp = byId('tfExpFmtInput');
                            if (!inp) return;
                            const cur = inp.value.trim();
                            inp.value = cur ? `${cur}|${k}` : k;
                            updatePreview();
                        };
                    });
                    byId('tfExpDownloadBtn')?.addEventListener('click', () => {
                        const text = byId('tfExpPreview')?.value || '';
                        if (!text) return toast('Hãy chọn ít nhất 1 trường dữ liệu trước.', 'warn');
                        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a'); a.href = url; a.download = 'tikflow_accounts.txt';
                        document.body.appendChild(a); a.click(); a.remove();
                        setTimeout(() => URL.revokeObjectURL(url), 4000);
                        toast(`Đã xuất ${records.length} tài khoản ra file TXT.`, 'success');
                    });
                    byId('tfExpCopyBtn')?.addEventListener('click', () => {
                        const text = byId('tfExpPreview')?.value || '';
                        if (!text) return toast('Chưa có dữ liệu để sao chép.', 'warn');
                        navigator.clipboard?.writeText(text).then(() => toast('Đã sao chép toàn bộ danh sách!', 'success')).catch(() => toast('Không sao chép được.', 'error'));
                    });
                } catch (e) { toast(e.message, 'error'); }
            }
        };
    });

    // ── Studio-Grade Check Post Modal Controller ────────────────────────
    const cpState = {
        channelId: '', user: {}, items: [], filter: 'all', search: '',
        selected: new Set(), hasMore: false, nextCursor: 0, loading: false,
        coverLoads: null, loadError: '',
        selectCount: 0, selecting: false,
        refillItems: [], mutation: null, prefetch: null,
    };
    let cpLayoutFrame = 0;
    const displayedPostCovers = new Map();

    function postCoverCacheKey(agentId, channelId, videoId) {
        return agentId ? JSON.stringify([agentId, channelId, videoId]) : '';
    }

    function checkPostCoverSource(itemId, channelId, covers) {
        if (!covers.requests.has(itemId)) {
            covers.requests.set(itemId, new Promise(resolve => covers.pending.set(itemId, resolve)));
            if (!covers.timer && !covers.loading) {
                covers.timer = setTimeout(() => flushCheckPostCovers(channelId, covers), 40);
            }
        }
        return covers.requests.get(itemId);
    }

    async function loadPostCoverImage(image, channelId, covers) {
        const live = () => image.isConnected && (covers.isCurrent ? covers.isCurrent() : covers === cpState.coverLoads);
        const id = image.dataset.tfCpCover;
        const cacheKey = postCoverCacheKey(covers.agentId, channelId, id);
        const tried = new Set();
        async function display(src) {
            if (!src || tried.has(src) || !live()) return false;
            tried.add(src);
            const loaded = await new Promise(resolve => {
                const finish = (ok) => {
                    clearTimeout(timer);
                    image.onload = image.onerror = null;
                    resolve(ok);
                };
                const timer = setTimeout(() => finish(false), 7000);
                image.onload = () => finish(true);
                image.onerror = () => finish(false);
                image.src = src;
            });
            if (!loaded || !live()) return false;
            image.style.visibility = '';
            image.parentElement.title = 'Mở video trên TikTok';
            if (cacheKey) {
                displayedPostCovers.delete(cacheKey);
                displayedPostCovers.set(cacheKey, src);
                if (displayedPostCovers.size > 200) displayedPostCovers.delete(displayedPostCovers.keys().next().value);
            }
            return true;
        }
        if (await display(displayedPostCovers.get(cacheKey))) return;
        if (image.dataset.tfCpPrimary === 'proxy' && await display(image.dataset.tfCpFallback)) return;
        if (covers.seedReady) await covers.seedReady;
        if (!live()) return;
        if (/^\d{15,24}$/.test(id) && await display(await checkPostCoverSource(id, channelId, covers))) return;
        if (await display(image.dataset.tfCpFallback)) return;
        if (live()) image.parentElement.title = 'Không tải được ảnh bìa';
    }

    async function loadPostCoversInOrder(container, channelId, covers) {
        const images = [...container.querySelectorAll('img[data-tf-cp-cover]')];
        let timer;
        await Promise.race([
            Promise.all(images.slice(0, 10).map(image => loadPostCoverImage(image, channelId, covers))),
            new Promise(resolve => { timer = setTimeout(resolve, 10000); }),
        ]);
        clearTimeout(timer);
        for (const image of images.slice(10)) void loadPostCoverImage(image, channelId, covers);
    }

    async function flushCheckPostCovers(channelId, state) {
        state.timer = null;
        state.loading = true;
        const loadNext = async () => {
            while (state.pending.size) {
                const [id, resolve] = state.pending.entries().next().value;
                state.pending.delete(id);
                let src = '';
                if ((state.isCurrent ? state.isCurrent() : state === cpState.coverLoads) && !state.unsupported) {
                    try {
                        const result = await apiCmd('check_post_covers', {
                            channel_id: channelId, item_ids: [id],
                        }, 28, state.agentId, AbortSignal.timeout(31000));
                        if (result.covers?.[id]) src = `data:image/jpeg;base64,${result.covers[id]}`;
                    } catch (error) {
                        if (/không hỗ trợ.*check_post_covers/i.test(error.message)) state.unsupported = true;
                    }
                }
                resolve(src);
            }
        };
        await Promise.all(Array.from({ length: Math.min(6, state.pending.size) }, loadNext));
        state.loading = false;
        if (state.pending.size) state.timer = setTimeout(() => flushCheckPostCovers(channelId, state), 0);
    }

    function fitModalVideoRows(overlay, dialog, viewport, rowSelector) {
        if (!overlay || !dialog?.getClientRects().length || !viewport) return;
        const rows = [...viewport.querySelectorAll(rowSelector)].slice(0, 10);
        if (!rows.length) {
            viewport.style.removeProperty('max-height');
            return;
        }
        const overlayStyle = getComputedStyle(overlay);
        const maxDialogHeight = overlay.clientHeight - parseFloat(overlayStyle.paddingTop) - parseFloat(overlayStyle.paddingBottom);
        const chromeHeight = [...dialog.children].reduce((height, child) =>
            child === viewport ? height : height + child.getBoundingClientRect().height, dialog.offsetHeight - dialog.clientHeight);
        const available = Math.max(0, Math.floor(maxDialogHeight - chromeHeight));
        const gutter = viewport.offsetHeight - viewport.clientHeight;
        const headerHeight = viewport.querySelector('thead').getBoundingClientRect().height;
        const rowHeight = Math.max(40, Math.min(62, Math.floor((available - headerHeight - gutter - 1) / rows.length)));
        viewport.style.setProperty('--tf-cp-row-height', `${rowHeight}px`);

        let height = headerHeight + gutter;
        for (const row of rows) {
            const nextHeight = height + row.getBoundingClientRect().height;
            if (Math.ceil(nextHeight) > available) break;
            height = nextHeight;
        }
        viewport.style.maxHeight = `${Math.min(available, Math.ceil(height))}px`;
    }

    function fitCheckPostRows() {
        if (cpLayoutFrame) return;
        cpLayoutFrame = requestAnimationFrame(() => {
            cpLayoutFrame = 0;
            fitModalVideoRows(byId('tfModalCheckPost'), byId('tfCpDialogBody'), byId('tfCpTableScroll'), '.tf-cp-video-row');
            fitModalVideoRows(byId('tfModalCheckResult'), byId('tfVpcsDialog'), byId('tfVpcsTableScroll'), '.tf-vpcs-row');
        });
    }

    window.addEventListener('resize', fitCheckPostRows);

    const postTimeFormatter = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Ho_Chi_Minh',
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });

    function fmtPostTime(ts) {
        const seconds = Number(ts);
        const date = new Date(seconds * 1000);
        if (seconds < 100000 || Number.isNaN(date.getTime())) return '—';
        return `${postTimeFormatter.format(date).replace(',', '')} (giờ VN)`;
    }

    function flagImgHtml(code) {
        let cc = String(code || '').trim().toLowerCase();
        if (cc === 'uk') cc = 'gb';
        if (/^[a-z]{2}$/.test(cc)) {
            return `<img src="https://flagcdn.com/24x18/${cc}.png" alt="${cc.toUpperCase()}" class="inline-block w-4 h-3 rounded-[2px] object-cover align-middle shadow-sm" onerror="this.style.display='none'" />`;
        }
        return '🌐';
    }

    function countryFlagFromCode(code) {
        return flagImgHtml(code);
    }

    function updateCpBatchBar() {
        const bar = byId('tfCpBatchBar');
        if (!bar) return;
        const n = cpState.selected.size;
        bar.classList.toggle('hidden', n <= 0);
        fitCheckPostRows();
        if (n > 0) {
            byId('tfCpBatchCount').textContent = String(n);
            byId('tfCpBatchHideLbl').textContent = `Ẩn ${n} video`;
            byId('tfCpBatchFriLbl').textContent = `Chuyển bạn bè (${n})`;
            byId('tfCpBatchPubLbl').textContent = `Công khai ${n} video`;
            byId('tfCpBatchDelLbl').textContent = `Xóa ${n} video`;
        }
    }

    function cpFilteredItems() {
        const q = (cpState.search || '').trim().toLowerCase();
        return (cpState.items || []).filter((v) => {
            if (cpState.filter === 'public' && v.visibility !== 1) return false;
            if (cpState.filter === 'private' && v.visibility !== 2) return false;
            if (cpState.filter === 'friends' && v.visibility !== 3) return false;
            if (cpState.filter === 'penalty' && (v.penalty_check || !(v.penalty_flag || v.shadowban || v.is_dup))) return false;
            if (q) {
                const hay = `${v.desc || ''} ${v.aweme_id || ''}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    }

    function checkPostSelectionTargets(rows = cpFilteredItems()) {
        return cpState.selectCount ? rows.slice(0, cpState.selectCount) : rows;
    }

    function updateCpSelectionButton(rows = cpFilteredItems()) {
        const selected = cpState.selected;
        const master = byId('tfCpChkAll');
        if (master) {
            const checked = rows.filter(item => selected.has(item.aweme_id)).length;
            master.checked = checked > 0 && checked === rows.length;
            master.indeterminate = checked > 0 && checked < rows.length;
        }
        const button = byId('tfCpSelectAllBtn');
        if (!button) return;
        const targets = checkPostSelectionTargets(rows);
        const canLoadTarget = cpState.hasMore && cpState.selectCount > rows.length;
        const allSelected = !canLoadTarget && targets.length > 0 && selected.size === targets.length
            && targets.every(item => selected.has(item.aweme_id));
        const label = allSelected ? 'Bỏ chọn' : cpState.selectCount ? `Chọn ${cpState.selectCount} video` : 'Chọn tất cả';
        button.textContent = cpState.selecting ? 'Đang tải video…' : `${label} (${selected.size}/${rows.length})`;
        button.disabled = cpState.selecting || cpState.loading || (!targets.length && !canLoadTarget);
    }

    function cpAvatarSrc(u) {
        if (u?.avatar_b64) return `data:image/jpeg;base64,${u.avatar_b64}`;
        if (u?.avatar_url) return `/api/proxy/image?url=${encodeURIComponent(u.avatar_url)}`;
        const lbl = (u?.display_name || u?.username || 'TK').replace(/^@/, '').trim() || 'TK';
        return `https://ui-avatars.com/api/?name=${encodeURIComponent(lbl)}&background=0ea5e9&color=fff&bold=true`;
    }

    function renderCheckPostModal() {
        const u = cpState.user || {};
        const chFromSnap = (latestState?.snapshot?.channels || []).find((c) => c.id === cpState.channelId) || {};
        const mergedUser = Object.assign({}, chFromSnap, u, {
            avatar_b64: u.avatar_b64 || chFromSnap.avatar_b64 || '',
            avatar_url: u.avatar_url || chFromSnap.avatar_url || '',
        });
        const avImg = byId('tfCpAvatarImg');
        if (avImg) {
            const fallbackUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent((mergedUser.display_name || mergedUser.username || 'TK').replace(/^@/, ''))}&background=0ea5e9&color=fff&bold=true`;
            avImg.onerror = () => { avImg.onerror = null; avImg.src = fallbackUrl; };
            avImg.src = cpAvatarSrc(mergedUser);
        }
        byId('tfCpDisplay').textContent = mergedUser.display_name || mergedUser.username || '';
        byId('tfCpFlag').innerHTML = flagImgHtml(mergedUser.country || 'US');
        if (byId('tfCpUsername')) byId('tfCpUsername').textContent = mergedUser.username || '';
        if (byId('tfCpUid')) byId('tfCpUid').textContent = `UID: ${mergedUser.uid || '-'}`;
        if (byId('tfCpCreated')) byId('tfCpCreated').textContent = `Tạo: ${mergedUser.create_date || '-'}`;

        // Account Dropdown Popover (1:1 index.html L1740-1771, scoped to current group!)
        const badge = byId('tfCpNickBadge');
        const listBox = byId('tfCpAccListContainer');
        if (latestState?.snapshot?.channels) {
            const allChs = latestState.snapshot.channels;
            const grpChs = channelsInGroup(latestState.snapshot);
            const listChs = grpChs.some((c) => c.id === cpState.channelId)
                ? grpChs
                : [allChs.find((c) => c.id === cpState.channelId), ...grpChs].filter(Boolean);
            if (badge) badge.textContent = `${listChs.length} nick`;
            if (byId('tfCpDropAccCount')) byId('tfCpDropAccCount').textContent = String(listChs.length);
            if (listBox) {
                listBox.innerHTML = listChs.map((c) => {
                    const active = c.id === cpState.channelId;
                    const src = cpAvatarSrc(c);
                    return `
                        <button type="button" data-tf-cp-pick-acc="${esc(c.id)}" class="w-full text-left px-2.5 py-2 rounded-xl flex items-center gap-2.5 transition ${active ? 'bg-cyan-950/90 border border-cyan-500/60' : 'hover:bg-slate-800/80 border border-transparent'}">
                            <img src="${esc(src)}" class="w-8 h-8 rounded-lg object-cover border border-slate-700 shrink-0" referrerpolicy="no-referrer" />
                            <div class="min-w-0 flex-1">
                                <div class="font-bold text-xs text-white truncate">${esc(c.display_name || c.username)}</div>
                                <div class="text-[10.5px] text-cyan-400 font-mono truncate">${esc(c.username)}${c.has_cookie ? '' : ' (chưa cookie)'}</div>
                            </div>
                            ${active ? '<i class="fa-solid fa-check text-cyan-400 text-xs"></i>' : ''}
                        </button>
                    `;
                }).join('');
                listBox.querySelectorAll('[data-tf-cp-pick-acc]').forEach((b) => {
                    b.onclick = () => {
                        byId('tfCpAccDropMenu')?.classList.add('hidden');
                        openCheckPostModal(b.getAttribute('data-tf-cp-pick-acc'), false);
                    };
                });
            }
        }

        // Counts
        const cntAll = cpState.items.length;
        const cntPub = cpState.items.filter((x) => x.visibility === 1).length;
        const cntPriv = cpState.items.filter((x) => x.visibility === 2).length;
        const cntFri = cpState.items.filter((x) => x.visibility === 3).length;
        const cntPen = cpState.items.filter((x) => !x.penalty_check && (x.penalty_flag || x.shadowban || x.is_dup)).length;
        byId('tfCpCntAll').textContent = String(cntAll);
        byId('tfCpCntPub').textContent = String(cntPub);
        byId('tfCpCntPriv').textContent = String(cntPriv);
        byId('tfCpCntFri').textContent = String(cntFri);
        byId('tfCpCntPen').textContent = String(cntPen);

        document.querySelectorAll('.tf-cp-flt').forEach((b) => {
            const active = b.getAttribute('data-tf-cp-flt') === cpState.filter;
            b.style.outline = active ? '2px solid #38bdf8' : 'none';
        });

        const rows = cpFilteredItems();
        const footer = byId('tfCpFooterText');
        if (!cntAll && (cpState.loading || cpState.loadError)) {
            footer.textContent = cpState.loading ? 'Đang chờ danh sách video…' : 'Chưa tải được danh sách video';
        } else {
            footer.innerHTML = `<span>Hiển thị <span class="font-bold text-white">${rows.length}</span> / <span class="font-bold text-white">${cntAll}</span> video trên kênh.</span>`;
        }
        const refreshBtn = byId('tfCpRefreshBtn');
        if (refreshBtn) refreshBtn.disabled = cpState.loading || Boolean(cpState.mutation);
        updateCpSelectionButton(rows);
        updateCpBatchBar();

        const lmBtn = byId('tfCpLoadMoreBtn');
        if (lmBtn) {
            const canLoadMore = cpState.hasMore || cpState.refillItems.length > 0;
            lmBtn.disabled = !canLoadMore || cpState.loading || Boolean(cpState.mutation || cpState.prefetch);
            lmBtn.classList.toggle('opacity-50', !canLoadMore);
            lmBtn.innerHTML = cpState.loading
                ? `<i class="fa-solid fa-spinner animate-spin"></i><span>${cntAll ? 'Đang tải thêm…' : 'Đang tải…'}</span>`
                : cpState.loadError && !cntAll
                ? '<span>Chưa tải được</span>'
                : canLoadMore
                ? '<i class="fa-solid fa-arrow-down"></i><span>Tải thêm video</span>'
                : '<i class="fa-solid fa-check"></i><span>Đã tải hết</span>';
        }

        const fypAppealable = cpState.items.filter((x) => !x.penalty_check && x.shadowban && ![1, 2, 3].includes(Number(x.appeal_status || 0)));
        const anyLostFyp = cpState.items.some((x) => !x.penalty_check && x.shadowban);
        const qaBtn = byId('tfCpQuickAppealBtn');
        if (qaBtn) {
            const canAppeal = fypAppealable.length > 0 && !cpState.loading;
            qaBtn.disabled = !canAppeal;
            qaBtn.classList.toggle('opacity-40', !canAppeal);
            qaBtn.classList.toggle('cursor-not-allowed', !canAppeal);
            qaBtn.classList.toggle('grayscale', !canAppeal);
            qaBtn.title = canAppeal
                ? `Gửi kháng nghị nhanh cho ${fypAppealable.length} video bị mất FYP`
                : (anyLostFyp ? 'Tất cả video mất FYP đang xét duyệt hoặc đã khôi phục' : 'Không có video nào bị mất FYP trong bảng Check Post');
            qaBtn.innerHTML = canAppeal
                ? `<i class="fa-solid fa-bolt text-amber-300"></i><span>Gửi kháng nghị nhanh (${fypAppealable.length})</span>`
                : `<i class="fa-solid fa-bolt text-slate-300"></i><span>Gửi kháng nghị nhanh</span>`;
        }

        const tbody = byId('tfCpTbody');
        if (cpState.loading && !cpState.items.length) {
            tbody.innerHTML = '<tr><td colspan="12" role="status" class="p-10 text-center text-cyan-300 font-bold"><i class="fa-solid fa-spinner animate-spin mr-2"></i>Đang tải danh sách video từ TikTok Studio…</td></tr>';
            return;
        }
        if (cpState.loadError && !cpState.items.length) {
            tbody.innerHTML = `<tr><td colspan="12" role="alert" class="p-10 text-center text-amber-300 font-bold">${esc(cpState.loadError)}</td></tr>`;
            return;
        }
        if (!rows.length) {
            const waitingForPenalties = cpState.filter === 'penalty' && cpState.items.some(item => item.penalty_check === 'pending');
            const status = waitingForPenalties ? 'Đang kiểm tra án phạt…' : 'Không có video nào phù hợp với bộ lọc.';
            tbody.innerHTML = `<tr><td colspan="12" role="status" class="p-10 text-center text-slate-400">${status}</td></tr>`;
            return;
        }

        tbody.innerHTML = rows.map((v, idx) => {
            const isSelected = cpState.selected.has(v.aweme_id);
            const checked = isSelected ? 'checked' : '';
            const thumb = v.cover_url ? `/api/proxy/image?strict=true&url=${encodeURIComponent(v.cover_url)}` : '';
            const isPriv = v.visibility === 2;
            const isFrd = v.visibility === 3;
            const studioCover = isPriv || isFrd;
            const openUrl = v.share_url || `https://www.tiktok.com/${(mergedUser.username || '').replace(/^@?/, '@')}/video/${v.aweme_id}`;

            const checkLabel = v.penalty_check === 'pending' ? 'Đang kiểm tra' : 'Chưa xác minh';
            const checkBadge = v.penalty_check ? `<span class="text-amber-300 text-[10px] font-bold">${checkLabel}</span>` : '';
            const apSt = Number(v.appeal_status ?? 0);
            const isRestored = Boolean(v.is_restored || apSt === 1);
            const shActive = !isRestored && Boolean(v.shadowban);
            const penActive = !isRestored && Boolean(v.penalty_flag || v.is_dup);

            const shHtml = checkBadge || (shActive
                ? `<button type="button" data-tf-cp-pen="${esc(v.aweme_id)}" title="${esc(v.shadow_reason || 'Bị hạn chế đề xuất Xu hướng (FYP) — Bấm để kháng nghị')}" class="h-[22px] px-2 rounded bg-rose-950/90 text-rose-300 border border-rose-800 text-[10px] font-bold leading-none inline-flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer hover:bg-rose-900"><i class="fa-solid fa-ban text-[8px] text-rose-400"></i><span>Mất FYP</span></button>`
                : `<span class="h-[22px] px-2 rounded bg-emerald-950/80 text-emerald-300 border border-emerald-800 text-[10px] font-bold leading-none inline-flex items-center justify-center gap-1 whitespace-nowrap"><i class="fa-solid fa-check text-[8px]"></i><span>Không</span></span>`);

            const penBtnStyle = (apSt === 2 || apSt === 3)
                ? {
                    cls: 'bg-amber-950/90 text-amber-300 border-amber-700 hover:bg-amber-900',
                    icon: '<i class="fa-solid fa-hourglass-half text-[8px] text-amber-300 flex-shrink-0"></i>',
                    label: 'Đang kháng',
                    title: v.penalty_details || 'Đang xét duyệt khiếu nại — Bấm để xem chi tiết',
                }
                : (apSt === 4
                    ? {
                        cls: 'bg-rose-950/90 text-rose-300 border-rose-700 hover:bg-rose-900',
                        icon: '<i class="fa-solid fa-circle-xmark text-[8px] text-rose-400 flex-shrink-0"></i>',
                        label: 'Kháng xịt',
                        title: v.penalty_details || 'Kháng nghị bị từ chối — Bấm để xem chi tiết',
                    }
                    : {
                        cls: 'bg-rose-950/90 text-rose-300 border-rose-800 hover:bg-rose-900',
                        icon: '<i class="fa-solid fa-triangle-exclamation text-[8px] text-amber-300 flex-shrink-0"></i>',
                        label: v.is_dup ? 'Trùng / BQ' : 'Vi phạm',
                        title: v.penalty_details || 'Đang dính án phạt kiểm duyệt TikTok — Bấm để kháng nghị',
                    });

            const penHtml = checkBadge || (penActive
                ? `<button type="button" data-tf-cp-pen="${esc(v.aweme_id)}" title="${esc(penBtnStyle.title)}" class="h-[22px] px-2 rounded border text-[10px] font-bold leading-none inline-flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer ${penBtnStyle.cls}">${penBtnStyle.icon}<span>${penBtnStyle.label}</span></button>`
                : `<span class="h-[22px] px-2 rounded bg-emerald-950/80 text-emerald-300 border border-emerald-800 text-[10px] font-bold leading-none inline-flex items-center justify-center gap-1 whitespace-nowrap"><i class="fa-solid fa-check text-[8px]"></i><span>Không</span></span>`);

            const statusHtml = isPriv
                ? `<span class="text-[11px] font-bold text-rose-400 inline-flex items-center justify-center gap-1"><i class="fa-solid fa-lock text-[10px] text-rose-400"></i><span>Riêng tư</span></span><span class="text-[9px] text-rose-400/80 font-medium">(Ẩn)</span>`
                : (isFrd
                    ? `<span class="text-[11px] font-bold text-amber-400 inline-flex items-center justify-center gap-1"><i class="fa-solid fa-user-group text-[10px] text-amber-400"></i><span>Bạn bè</span></span>`
                    : `<span class="text-[11px] font-bold text-emerald-400 inline-flex items-center justify-center gap-1"><i class="fa-solid fa-globe text-[10px] text-emerald-400"></i><span>Công khai</span></span>`);

            const visBtnCls = isPriv
                ? 'bg-rose-950/80 text-rose-300 border-rose-800 hover:bg-rose-900'
                : (isFrd ? 'bg-amber-950/80 text-amber-300 border-amber-800 hover:bg-amber-900' : 'bg-sky-950/90 text-sky-200 border-sky-700 hover:bg-sky-900');
            const visBtnInner = isPriv
                ? '<i class="fa-solid fa-lock text-[8px]"></i> Riêng tư'
                : (isFrd ? '<i class="fa-solid fa-user-group text-[8px]"></i> Bạn bè' : '<i class="fa-solid fa-earth-americas text-[8px]"></i> Công khai');

            return `
                <tr class="tf-cp-video-row hover:bg-slate-900/60 transition ${isSelected ? 'bg-cyan-950/20' : ''}">
                    <!-- Chọn -->
                    <td class="py-1 px-2 text-center border-r border-slate-800/80">
                        <input type="checkbox" class="tf-cp-chk rounded bg-slate-900 border-slate-700 text-cyan-500 focus:ring-0 cursor-pointer" data-vid="${esc(v.aweme_id)}" ${checked} />
                    </td>
                    <!-- # -->
                    <td class="py-1 px-1 text-center text-slate-500 font-mono text-[11px] border-r border-slate-800/80">${idx + 1}</td>
                    <!-- Ảnh bìa -->
                    <td class="py-1 px-1 text-center border-r border-slate-800/80">
                        <a href="${esc(openUrl)}" target="_blank" title="Đang tải ảnh bìa" class="tf-cp-cover relative rounded-md overflow-hidden bg-slate-950 border border-slate-700/80 group inline-block cursor-pointer shadow-sm">
                            <span class="absolute inset-0 flex items-center justify-center pb-2 text-slate-500" aria-hidden="true"><i class="fa-solid fa-image text-xs"></i></span>
                            <img data-tf-cp-cover="${esc(v.aweme_id)}" data-tf-cp-primary="${studioCover ? 'agent' : 'proxy'}" data-tf-cp-fallback="${esc(thumb)}" style="visibility:hidden" class="relative block w-full h-full object-cover group-hover:scale-110 transition duration-300" referrerpolicy="no-referrer" alt="" />
                            ${v.duration_str ? `<span class="absolute bottom-0.5 right-0.5 px-1 py-0 rounded text-[9px] font-bold text-white font-mono bg-black/85 backdrop-blur-sm">${esc(v.duration_str)}</span>` : ''}
                            <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition"><i class="fa-solid fa-play text-[10px]"></i></div>
                        </a>
                    </td>
                    <!-- Mô tả & Thời gian -->
                    <td class="py-1.5 px-3 w-[270px] whitespace-normal text-center border-r border-slate-800/80">
                        <div class="tf-cp-description flex flex-col items-center justify-center">
                            <p class="text-xs text-slate-100 font-medium line-clamp-2 break-words leading-relaxed text-center" title="${esc(v.desc)}">${esc(v.desc)}</p>
                            <div class="flex items-center justify-center gap-1.5 text-[11px] text-slate-100 font-semibold font-mono tracking-tight">
                                <i class="fa-regular fa-clock text-cyan-400 text-[10px]"></i>
                                <span>${fmtPostTime(v.create_time)}</span>
                            </div>
                        </div>
                    </td>
                    <!-- Views -->
                    <td class="py-1 px-1.5 w-24 text-center font-mono border-r border-slate-800/80">
                        <div class="flex flex-col items-center justify-center leading-tight">
                            <i class="fa-regular fa-eye text-cyan-400 text-xs" title="Lượt xem"></i>
                            <span class="font-bold text-white text-xs sm:text-[13px] mt-0.5 font-mono tracking-tight whitespace-nowrap">${fmtNum(v.play_count)}</span>
                        </div>
                    </td>
                    <!-- Chỉ số phụ (2x2 FontAwesome 1:1) -->
                    <td class="py-1 px-1 text-center border-r border-slate-800/80">
                        <div class="tf-cp-metrics inline-grid grid-cols-2 gap-x-3.5 text-center font-mono mx-auto">
                            <div class="flex flex-col items-center justify-center leading-tight" title="Lượt thích">
                                <i class="fa-solid fa-heart text-rose-500 text-[13px]"></i>
                                <span class="text-[11px] font-bold text-slate-100 mt-0.5">${fmtNum(v.digg_count)}</span>
                            </div>
                            <div class="flex flex-col items-center justify-center leading-tight" title="Bình luận">
                                <i class="fa-solid fa-comment text-sky-400 text-[13px]"></i>
                                <span class="text-[11px] font-bold text-slate-100 mt-0.5">${fmtNum(v.comment_count)}</span>
                            </div>
                            <div class="flex flex-col items-center justify-center leading-tight" title="Chia sẻ">
                                <i class="fa-solid fa-arrow-trend-up text-emerald-400 text-[13px]"></i>
                                <span class="text-[11px] font-bold text-slate-100 mt-0.5">${fmtNum(v.share_count)}</span>
                            </div>
                            <div class="flex flex-col items-center justify-center leading-tight" title="Lưu ghim">
                                <i class="fa-solid fa-bookmark text-amber-400 text-[13px]"></i>
                                <span class="text-[11px] font-bold text-slate-100 mt-0.5">${fmtNum(v.collect_count)}</span>
                            </div>
                        </div>
                    </td>
                    <!-- Quốc gia -->
                    <td class="py-1 px-1 text-center border-r border-slate-800/80">
                        <div class="inline-flex items-center justify-center gap-1 font-bold text-[11px] text-slate-300">
                            ${flagImgHtml(v.geo)}
                            <span>${esc(v.geo)}</span>
                        </div>
                    </td>
                    <!-- Shadowban -->
                    <td class="py-1 px-1 text-center border-r border-slate-800/80">${shHtml}</td>
                    <!-- Án phạt -->
                    <td class="py-1 px-2 w-40 text-center border-r border-slate-800/80">${penHtml}</td>
                    <!-- Trạng thái -->
                    <td class="py-1 px-2 w-28 text-center border-r border-slate-800/80">
                        <div class="flex flex-col items-center justify-center leading-tight">${statusHtml}</div>
                    </td>
                    <!-- aweme_id -->
                    <td class="py-1 px-1 text-center border-r border-slate-800/80">
                        <div data-tf-cp-copy="${esc(v.aweme_id)}" title="Click để sao chép ID: ${esc(v.aweme_id)}" class="inline-flex items-center justify-center gap-1.5 font-mono text-[11px] text-slate-200 hover:text-cyan-200 bg-slate-950/85 hover:bg-cyan-950/80 px-2 py-0.5 rounded border border-slate-800 hover:border-cyan-400/65 transition active:scale-95 select-none cursor-pointer">
                            <span>${esc(v.aweme_id)}</span>
                            <a href="${esc(openUrl)}" target="_blank" onclick="event.stopPropagation()" class="text-cyan-400 hover:text-emerald-400 transition ml-0.5" title="Mở video TikTok">
                                <i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i>
                            </a>
                        </div>
                    </td>
                    <!-- Thao tác (Custom Dark Dropdown + Red Xoá Button 1:1 index.html L10445-10482) -->
                    <td class="py-1 px-1.5 text-center">
                        <div class="tf-cp-row-actions flex flex-col w-24 mx-auto">
                            <div class="relative w-full">
                                <button type="button" data-tf-cp-visbtn="${esc(v.aweme_id)}" class="w-full text-[10px] font-bold py-1 px-1.5 rounded transition flex items-center justify-center gap-1.5 border shadow-sm ${visBtnCls}" title="Bấm để chọn trạng thái hiển thị">
                                    <span class="inline-flex items-center gap-1">${visBtnInner}</span>
                                    <i class="fa-solid fa-chevron-down text-[8px] opacity-70"></i>
                                </button>
                                <div data-tf-cp-vismenu="${esc(v.aweme_id)}" class="hidden absolute left-0 right-0 mt-1 w-full bg-[#080d1a] border border-slate-700/90 rounded-lg shadow-2xl p-1 z-30 space-y-0.5 text-center">
                                    <button type="button" data-tf-cp-setvis="${esc(v.aweme_id)}" data-vis="1" class="w-full text-center px-1 py-1 rounded text-[10px] font-bold text-emerald-300 hover:bg-emerald-950/80 flex items-center justify-center gap-1 transition"><i class="fa-solid fa-earth-americas text-[9px]"></i> <span>Công khai</span></button>
                                    <button type="button" data-tf-cp-setvis="${esc(v.aweme_id)}" data-vis="2" class="w-full text-center px-1 py-1 rounded text-[10px] font-bold text-rose-300 hover:bg-rose-950/80 flex items-center justify-center gap-1 transition"><i class="fa-solid fa-lock text-[9px]"></i> <span>Riêng tư</span></button>
                                    <button type="button" data-tf-cp-setvis="${esc(v.aweme_id)}" data-vis="3" class="w-full text-center px-1 py-1 rounded text-[10px] font-bold text-amber-300 hover:bg-amber-950/80 flex items-center justify-center gap-1 transition"><i class="fa-solid fa-user-group text-[9px]"></i> <span>Bạn bè</span></button>
                                </div>
                            </div>
                            <button type="button" data-tf-cp-del="${esc(v.aweme_id)}" class="w-full text-[10px] font-bold py-1 px-1 rounded bg-red-800 hover:bg-red-700 text-white border border-red-600 flex items-center justify-center gap-1 transition active:scale-95 shadow-sm" title="Xóa video khỏi kênh">
                                <i class="fa-solid fa-trash-can text-[9px]"></i> <span>Xoá</span>
                            </button>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');

        if (cpState.coverLoads) void loadPostCoversInOrder(tbody, cpState.channelId, cpState.coverLoads);
        tbody.querySelectorAll('.tf-cp-chk').forEach((chk) => {
            chk.onchange = () => {
                const id = chk.dataset.vid;
                if (chk.checked) cpState.selected.add(id); else cpState.selected.delete(id);
                updateCpSelectionButton(rows);
                updateCpBatchBar();
            };
        });
        tbody.querySelectorAll('[data-tf-cp-copy]').forEach((el) => {
            el.onclick = () => {
                const id = el.getAttribute('data-tf-cp-copy');
                navigator.clipboard?.writeText(id).catch(() => {});
                toast(`Đã sao chép ID: ${id}`, 'success');
            };
        });
        tbody.querySelectorAll('[data-tf-cp-pen]').forEach((btn) => {
            btn.onclick = () => {
                const vid = btn.getAttribute('data-tf-cp-pen');
                const v = cpState.items.find((x) => x.aweme_id === vid);
                if (!v) return;
                openPenaltyRecordModal(cpState.channelId, v, () => renderCheckPostModal());
            };
        });
        tbody.querySelectorAll('[data-tf-cp-visbtn]').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                const vid = btn.getAttribute('data-tf-cp-visbtn');
                tbody.querySelectorAll('[data-tf-cp-vismenu]').forEach((m) => {
                    if (m.getAttribute('data-tf-cp-vismenu') === vid) m.classList.toggle('hidden');
                    else m.classList.add('hidden');
                });
            };
        });
        tbody.querySelectorAll('[data-tf-cp-setvis]').forEach((opt) => {
            opt.onclick = async (e) => {
                e.stopPropagation();
                const vid = opt.getAttribute('data-tf-cp-setvis');
                const vis = Number(opt.getAttribute('data-vis'));
                tbody.querySelectorAll('[data-tf-cp-vismenu]').forEach((m) => m.classList.add('hidden'));
                await runCheckPostRowAction([vid], vis);
            };
        });
        tbody.querySelectorAll('[data-tf-cp-del]').forEach((btn) => {
            btn.onclick = async () => {
                const vid = btn.getAttribute('data-tf-cp-del');
                if (!confirm(`Xoá vĩnh viễn video ${vid}?`)) return;
                await runCheckPostRowAction([vid]);
            };
        });
    }

    // ── Biên Bản Án Phạt & Kiểm Duyệt Video (1:1 Desktop App — Screenshot 2) ──
    function openPenaltyRecordModal(channelId, v, onUpdated = null) {
        const vid = String(v.aweme_id || v.vid || v.id || '');
        const desc = String(v.desc || v.description || '—');
        const issuer = String(v.issuer || 'FQ');
        const penId = String(v.penalty_id ?? '0');
        const apSt = Number(v.appeal_status ?? 0);
        const ch = (latestState?.snapshot?.channels || []).find((c) => c.id === channelId) || cpState.user || {};
        const uname = String(ch.username || '').replace(/^@?/, '@');
        const videoUrl = v.share_url || (uname !== '@' ? `https://www.tiktok.com/${uname}/video/${vid}` : `https://www.tiktok.com/video/${vid}`);
        const reasonDetail = String(v.penalty_details || v.shadow_reason || 'Không đủ điều kiện xuất hiện trên bảng tin Cho bạn (Mã 09 · Hạn chế FYP)');

        let statusBadgeHtml = `<span class="font-extrabold text-rose-400">🚨 VI PHẠM / HẠN CHẾ FYP</span>`;
        let appealStatusHtml = `<span class="font-bold text-slate-300">Chưa gửi kháng nghị</span>`;
        let appealNoteLines = `Trạng thái kháng nghị: Chưa gửi kháng nghị.\nBạn có thể bấm "Gửi kháng nghị ngay" bên dưới để gửi đơn khiếu nại trực tiếp lên TikTok.`;
        let actionBtnHtml = `<button type="button" id="tfPenAppealNowBtn" class="px-5 py-2.5 rounded-xl bg-[#dc2646] hover:bg-[#e11d48] border border-rose-400/60 text-white font-extrabold text-xs flex items-center gap-1.5 shadow"><i class="fa-solid fa-bolt text-amber-300"></i><span>Gửi kháng nghị ngay</span></button>`;

        if (apSt === 2 || apSt === 3) {
            statusBadgeHtml = `<span class="font-extrabold text-amber-400">⏳ ĐANG XÉT DUYỆT KHIẾU NẠI</span>`;
            appealStatusHtml = `<span class="font-bold text-amber-400">Đang xét duyệt khiếu nại (In Review)</span>`;
            appealNoteLines = `Trạng thái kháng nghị: Đang xét duyệt khiếu nại (In Review)\nHệ thống đã ghi nhận đơn khiếu nại. Đội ngũ kiểm duyệt TikTok đang xử lý và xem xét lại video.`;
            actionBtnHtml = `<button type="button" disabled class="px-5 py-2.5 rounded-xl bg-[#7f1d38] border border-rose-500/40 text-rose-200/90 font-extrabold text-xs flex items-center gap-2 cursor-not-allowed"><span>🔘</span><span>Đang xét duyệt</span></button>`;
        } else if (apSt === 1) {
            statusBadgeHtml = `<span class="font-extrabold text-emerald-400">✅ ĐÃ KHÔI PHỤC (KHÁNG THÀNH CÔNG)</span>`;
            appealStatusHtml = `<span class="font-bold text-emerald-400">Đã khôi phục (Approved)</span>`;
            appealNoteLines = `Trạng thái kháng nghị: Đã khôi phục (Approved)\nTikTok đã chấp nhận đơn khiếu nại và gỡ bỏ án phạt cho video này.`;
            actionBtnHtml = `<button type="button" disabled class="px-5 py-2.5 rounded-xl bg-emerald-800/80 border border-emerald-400/50 text-emerald-100 font-extrabold text-xs flex items-center gap-1.5 cursor-not-allowed"><span>✅</span><span>Đã khôi phục</span></button>`;
        } else if (apSt === 4) {
            statusBadgeHtml = `<span class="font-extrabold text-rose-400">❌ KHÁNG NGHỊ BỊ TỪ CHỐI</span>`;
            appealStatusHtml = `<span class="font-bold text-rose-400">Bị từ chối (Rejected)</span>`;
            appealNoteLines = `Trạng thái kháng nghị: Bị từ chối (Rejected)\nĐơn khiếu nại trước đó chưa được TikTok chấp nhận.`;
        }

        const penIdLabel = (!penId || penId === '0')
            ? `Mã 0 (Tự động ${esc(issuer)} · Hạn chế FYP)`
            : `Mã ${esc(penId)}`;

        showDesktopModal('max-w-[560px]', `
            <div class="rounded-2xl border border-slate-700/80 bg-[#121622] p-5 space-y-4 text-xs text-slate-200 shadow-2xl">
                <!-- Header -->
                <div class="flex items-start justify-between gap-3">
                    <div class="flex items-center gap-3.5">
                        <div class="w-12 h-12 rounded-xl bg-[#1a2236] border border-slate-700 flex items-center justify-center text-2xl shrink-0 shadow-inner">⚖️</div>
                        <div>
                            <h3 class="text-lg font-black text-white leading-tight">Biên Bản Án Phạt &amp; Kiểm Duyệt Video</h3>
                            <div class="text-xs text-slate-300 font-mono mt-0.5">Video ID: ${esc(vid)}</div>
                        </div>
                    </div>
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-slate-800 hover:bg-rose-600 text-white font-bold shrink-0">×</button>
                </div>

                <!-- Tiêu đề box -->
                <div class="rounded-xl border border-slate-700/70 bg-[#10192b] px-4 py-3.5 text-sm text-slate-100 leading-relaxed break-words">
                    <span class="font-bold text-slate-300">Tiêu đề:</span> ${esc(desc)}
                </div>

                <!-- Metadata + Lý do vi phạm box -->
                <div class="rounded-xl border border-slate-700/70 bg-[#10192b] p-4 space-y-3">
                    <div class="grid grid-cols-[175px_1fr] gap-y-2 gap-x-3 text-[13px] items-center">
                        <span class="text-slate-300 font-semibold">Trạng thái án phạt:</span>
                        <div>${statusBadgeHtml}</div>
                        <span class="text-slate-300 font-semibold">Đơn vị kiểm duyệt (Issuer):</span>
                        <div class="font-extrabold text-sky-400">${esc(issuer)}</div>
                        <span class="text-slate-300 font-semibold">Mã án phạt (Penalty ID):</span>
                        <div class="text-slate-200 font-semibold">${penIdLabel}</div>
                        <span class="text-slate-300 font-semibold">Trạng thái kháng nghị:</span>
                        <div>${appealStatusHtml}</div>
                    </div>

                    <div class="pt-1 space-y-2">
                        <div class="text-[11.5px] font-extrabold text-sky-400 uppercase tracking-wide">LÝ DO VI PHẠM &amp; NỘI DUNG BIÊN BẢN:</div>
                        <div class="rounded-xl border border-slate-700/80 bg-[#090d16] p-4 text-[13px] leading-relaxed text-[#f87171] font-semibold space-y-3">
                            <div>• ${esc(reasonDetail)}</div>
                            <div>Chi tiết án phạt: ${esc(reasonDetail)}</div>
                            <div class="whitespace-pre-line">${esc(appealNoteLines)}</div>
                        </div>
                    </div>
                    <div id="tfPenAppealMsg" class="text-xs font-bold"></div>
                </div>

                <!-- Footer -->
                <div class="flex items-center justify-between gap-3 pt-1">
                    <a href="${esc(videoUrl)}" target="_blank" rel="noopener" class="px-4 py-2.5 rounded-xl bg-[#2563eb] hover:bg-[#1d4ed8] border border-sky-300/60 text-white font-extrabold text-xs inline-flex items-center gap-2 shadow">
                        <span>📁</span><span>Mở Video</span>
                    </a>
                    ${actionBtnHtml}
                </div>
            </div>
        `);

        byId('tfPenAppealNowBtn')?.addEventListener('click', async () => {
            try {
                const r = await withOverlay('Đang gửi đơn kháng nghị video...', vid, () => apiCmd('post_appeal_video', {
                    channel_id: channelId,
                    aweme_id: vid,
                    penalty_id: penId,
                    reason_text: 'This video is original edited content and follows TikTok Community Guidelines. Please review again.',
                }, 35));
                const ok = Boolean(r?.success);
                if (ok) {
                    v.appeal_status = 2;
                    toast(`✅ Đã gửi kháng nghị video ${vid}!`, 'success');
                    if (typeof onUpdated === 'function') onUpdated();
                    openPenaltyRecordModal(channelId, v, onUpdated);
                } else {
                    const msgEl = byId('tfPenAppealMsg');
                    if (msgEl) {
                        msgEl.className = 'text-xs font-bold text-amber-300';
                        msgEl.textContent = `❌ ${r?.error || r?.message || 'TikTok chưa chấp nhận đơn kháng nghị.'}`;
                    }
                }
            } catch (e) {
                const msgEl = byId('tfPenAppealMsg');
                if (msgEl) { msgEl.className = 'text-xs font-bold text-rose-400'; msgEl.textContent = '❌ ' + e.message; }
            }
        });
    }

    async function fetchVerifiedCheckPostPage(channelId, covers, cursor, count) {
        const page = await apiCmd('direct_check', {
            mode: 'post', channel_ids: [channelId], cursor, count, post_list_only: true,
        }, 85, covers?.agentId, AbortSignal.timeout(88000));
        const incoming = page.items || [];
        if (page.api_error && !incoming.length) throw new Error(page.api_error);
        const detailKey = page.post_detail_key;
        const pendingIds = new Set(incoming.filter(item => item.penalty_check === 'pending').map(item => item.aweme_id));
        let updates = new Map();
        if (detailKey && pendingIds.size && covers === cpState.coverLoads) {
            try {
                const details = await apiCmd('direct_check', {
                    mode: 'post', channel_ids: [channelId], post_detail_key: detailKey,
                }, 85, covers?.agentId, AbortSignal.timeout(88000));
                updates = new Map((details.items || []).map(item => [item.aweme_id, item]));
                if (details.user) page.user = details.user;
            } catch (_) {
                // Preserve the list and label unverified items explicitly.
            }
        }
        const fields = ['penalty_check', 'shadowban', 'shadow_reason', 'penalty_flag', 'penalty_details',
            'penalty_id', 'issuer', 'appeal_status', 'is_dup', 'is_fyp_restricted', 'is_copyright',
            'is_crp_punished', 'is_takedown', 'group_id'];
        for (const item of incoming) {
            if (!pendingIds.has(item.aweme_id) || item.penalty_check !== 'pending') continue;
            const update = updates.get(item.aweme_id);
            if (update) {
                for (const key of fields) item[key] = update[key];
            } else {
                item.penalty_check = 'unavailable';
            }
        }
        return page;
    }

    async function refillCheckPostRows(operation, limit) {
        await cpState.prefetch;
        if (cpState.mutation !== operation) return;
        while (cpState.items.length < limit) {
            if (cpState.refillItems.length) {
                cpState.items.push(cpState.refillItems.shift());
                continue;
            }
            if (!cpState.hasMore) return;
            const cursor = cpState.nextCursor;
            if (operation.cursors.has(cursor)) {
                cpState.hasMore = false;
                return;
            }
            operation.cursors.add(cursor);
            const page = await fetchVerifiedCheckPostPage(operation.channelId, operation.covers, cursor, 20);
            if (cpState.mutation !== operation) return;
            const seen = new Set(cpState.items.map(item => String(item.aweme_id)));
            const incoming = (page.items || []).filter(item => {
                const id = String(item.aweme_id);
                if (seen.has(id) || operation.deleted.has(id)) return false;
                seen.add(id);
                return true;
            });
            cpState.refillItems = incoming;
            cpState.nextCursor = page.next_cursor || 0;
            cpState.hasMore = Boolean(page.has_more && cpState.nextCursor && cpState.nextCursor !== cursor);
        }
    }

    async function sendCheckPostRowAction(operation, id, visibility) {
        const deleting = visibility === undefined;
        const payload = { channel_id: operation.channelId, item_ids: [id] };
        if (!deleting) payload.visibility_type = visibility;
        const retryDelays = [600, 1400];
        for (let attempt = 0; ; attempt++) {
            let failure;
            try {
                const response = await apiCmd(deleting ? 'post_delete' : 'post_visibility', payload, 30, operation.covers?.agentId);
                if ((response.ok_ids || []).some(value => String(value) === id)) return { id };
                failure = new Error(response.failed?.[0]?.error || 'TikTok chưa xác nhận thao tác.');
            } catch (error) {
                failure = error;
            }
            const transient = [500, 502, 503, 504].includes(failure.status)
                || /internal server error|bad gateway|service unavailable|gateway timeout|failed to fetch|networkerror/i.test(failure.message);
            if (!transient || attempt >= retryDelays.length || cpState.mutation !== operation) {
                return { id, error: failure };
            }
            await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
            if (cpState.mutation !== operation) return { id, error: failure };
        }
    }

    async function runCheckPostRowAction(ids, visibility) {
        if (cpState.mutation || cpState.loading) return toast('Đang xử lý bảng video, vui lòng chờ.', 'warn');
        const deleting = visibility === undefined;
        const operation = { channelId: cpState.channelId, covers: cpState.coverLoads, deleted: new Set(), cursors: new Set(), fading: false };
        cpState.mutation = operation;
        const limit = Math.max(20, cpState.items.length);
        const failures = [];
        let completed = 0;
        let refillError = '';
        let refillTask = null;
        let nextIndex = 0;
        const pending = new Map();
        const startNext = () => {
            if (nextIndex >= ids.length || cpState.mutation !== operation) return;
            const id = ids[nextIndex++];
            pending.set(id, sendCheckPostRowAction(operation, id, visibility));
        };
        renderCheckPostModal();
        try {
            for (let slot = 0; slot < Math.min(3, ids.length); slot++) startNext();
            while (pending.size && cpState.mutation === operation) {
                const { id, error } = await Promise.race(pending.values());
                pending.delete(id);
                if (cpState.mutation !== operation) break;
                startNext();
                if (error) {
                    failures.push(error.message);
                    continue;
                }
                completed++;
                if (deleting) {
                    operation.deleted.add(id);
                    const row = byId('tfCpTbody')?.querySelector(`[data-tf-cp-del="${CSS.escape(id)}"]`)?.closest('tr');
                    if (row && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
                        operation.fading = true;
                        await row.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateX(10px)' }], { duration: 220, fill: 'forwards' }).finished.catch(() => {});
                        operation.fading = false;
                    }
                    if (cpState.mutation !== operation) break;
                    cpState.items = cpState.items.filter(item => String(item.aweme_id) !== id);
                } else {
                    const item = cpState.items.find(item => String(item.aweme_id) === id);
                    if (item) item.visibility = visibility;
                }
                cpState.selected.delete(id);
                renderCheckPostModal();
                if (deleting && !refillTask && !refillError) {
                    refillTask = refillCheckPostRows(operation, limit)
                        .then(() => {
                            if (cpState.mutation === operation && !operation.fading) renderCheckPostModal();
                        }, error => { refillError = error.message; })
                        .finally(() => { refillTask = null; });
                }
            }
        } finally {
            await refillTask;
            if (cpState.mutation === operation) {
                cpState.mutation = null;
                renderCheckPostModal();
            }
        }
        const result = `${deleting ? 'Đã xoá' : 'Đã đổi chế độ cho'} ${completed}/${ids.length} video.`;
        const detail = failures[0] || (refillError && `Chưa bù được video: ${refillError}`);
        toast(detail ? `${result} ${detail}` : result, detail ? 'warn' : 'success');
    }

    async function openCheckPostModal(channelId, append = false) {
        if (!channelId) return;
        if (cpState.mutation || (cpState.loading && channelId === cpState.channelId)) return;
        if (append && cpState.prefetch) return cpState.prefetch;
        if (append && cpState.refillItems.length) {
            cpState.items.push(...cpState.refillItems.splice(0, 20));
            renderCheckPostModal();
            return;
        }
        cpState.channelId = channelId;
        if (!append) {
            cpState.mutation = null;
            cpState.refillItems = [];
            cpState.prefetch = null;
            byId('tfModalCheckPost').classList.add('hidden');
            cpState.coverLoads = {
                requests: new Map(), pending: new Map(),
                agentId: latestState?.agent_id || latestState?.snapshot?.machine?.agent_id,
            };
            cpState.items = [];
            cpState.user = {};
            cpState.selected.clear();
            cpState.filter = 'all';
            cpState.search = '';
            cpState.nextCursor = 0;
            cpState.hasMore = false;
            cpState.selectCount = 0;
            cpState.selecting = false;
            if (byId('tfCpSelectCount')) byId('tfCpSelectCount').value = '';
            if (byId('tfCpSearch')) byId('tfCpSearch').value = '';
        }
        const coverLoads = cpState.coverLoads;
        const cursor = append ? cpState.nextCursor : 0;
        cpState.loading = true;
        cpState.loadError = '';
        if (append) renderCheckPostModal();
        else showLoadingOverlay('Đang kiểm tra trạng thái 10 video đầu…', channelLabelById(channelId));
        try {
            const r = await fetchVerifiedCheckPostPage(channelId, coverLoads, cursor, append ? 20 : 10);
            if (coverLoads !== cpState.coverLoads) return;
            if (!append) cpState.user = r.user || {};
            const incoming = r.items || [];
            if (append) {
                const seen = new Set(cpState.items.map((x) => x.aweme_id));
                const fresh = incoming.filter(item => !seen.has(item.aweme_id));
                cpState.items.push(...fresh.slice(0, 20));
                cpState.refillItems = fresh.slice(20);
            } else {
                cpState.items = incoming.slice(0, 10);
                cpState.refillItems = incoming.slice(10);
            }
            cpState.nextCursor = r.next_cursor || 0;
            cpState.hasMore = Boolean(r.has_more && cpState.nextCursor && cpState.nextCursor !== cursor);
        } catch (e) {
            if (coverLoads !== cpState.coverLoads) return;
            cpState.loadError = e.name === 'TimeoutError' || /quá thời gian phản hồi/i.test(e.message)
                ? 'Check Post quá thời gian chờ. Bấm Tải lại để thử lại.'
                : e.message;
            if (append) toast(cpState.loadError, 'error');
        } finally {
            if (coverLoads === cpState.coverLoads) {
                cpState.loading = false;
                if (!append) {
                    hideLoadingOverlay();
                    byId('tfModalCheckPost').classList.remove('hidden');
                    if ((cpState.hasMore || cpState.refillItems.length) && !cpState.loadError) {
                        cpState.prefetch = prefetchNextCheckPostPage(channelId, coverLoads);
                    }
                }
                renderCheckPostModal();
            }
        }
    }

    async function prefetchNextCheckPostPage(channelId, covers) {
        const cursor = cpState.nextCursor;
        try {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            if (covers !== cpState.coverLoads) return;
            const remaining = Math.max(0, 20 - cpState.items.length);
            if (cpState.refillItems.length < remaining && cpState.hasMore) {
                const page = await fetchVerifiedCheckPostPage(channelId, covers, cursor, 10);
                if (covers !== cpState.coverLoads) return;
                const seen = new Set([...cpState.items, ...cpState.refillItems].map(item => String(item.aweme_id)));
                for (const item of (page.items || [])) {
                    const id = String(item.aweme_id);
                    if (seen.has(id) || cpState.mutation?.deleted.has(id)) continue;
                    cpState.refillItems.push(item);
                    seen.add(id);
                }
                cpState.nextCursor = page.next_cursor || 0;
                cpState.hasMore = Boolean(page.has_more && cpState.nextCursor && cpState.nextCursor !== cursor);
            }
        } catch (_) {
            // Keep the cursor so the next manual load can retry this page.
        } finally {
            if (covers === cpState.coverLoads) {
                cpState.items.push(...cpState.refillItems.splice(0, Math.max(0, 20 - cpState.items.length)));
                cpState.prefetch = null;
                if (!cpState.mutation?.fading) renderCheckPostModal();
            }
        }
    }

    // Wire Check Post modal controls (Header + Filter + Footer 1:1 Desktop App)
    document.querySelectorAll('.tf-cp-flt').forEach((b) => {
        b.onclick = () => { cpState.filter = b.getAttribute('data-tf-cp-flt'); renderCheckPostModal(); };
    });
    byId('tfCpSearch')?.addEventListener('input', (e) => { cpState.search = e.target.value || ''; renderCheckPostModal(); });
    byId('tfCpOpenChannelBtn')?.addEventListener('click', () => {
        const ch = (latestState?.snapshot?.channels || []).find((c) => c.id === cpState.channelId) || cpState.user || {};
        const u = String(ch.username || '').replace(/^@?/, '@');
        if (u && u !== '@') window.open(`https://www.tiktok.com/${u}`, '_blank', 'noopener');
        else toast('Chưa xác định được username kênh.', 'warn');
    });
    byId('tfCpVpcs2Btn')?.addEventListener('click', () => {
        if (cpState.channelId) renderVpcs2Modal(cpState.channelId).catch((e) => toast(e.message, 'error'));
    });
    byId('tfCpAppealBtn')?.addEventListener('click', () => {
        if (cpState.channelId) renderAppealModal(cpState.channelId).catch((e) => toast(e.message, 'error'));
    });
    byId('tfCpRefreshBtn')?.addEventListener('click', () => openCheckPostModal(cpState.channelId, false));
    byId('tfCpAddNickBtn')?.addEventListener('click', () => openAccountModal(''));
    byId('tfCpLoadMoreBtn')?.addEventListener('click', () => {
        if (!cpState.hasMore && !cpState.refillItems.length) return toast('Đã tải hết toàn bộ video trên kênh.', 'info');
        openCheckPostModal(cpState.channelId, true);
    });
    byId('tfCpAccDropBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        byId('tfCpAccDropMenu')?.classList.toggle('hidden');
    });
    byId('tfCpDropAddNickBtn')?.addEventListener('click', () => {
        byId('tfCpAccDropMenu')?.classList.add('hidden');
        openAccountModal('');
    });
    document.addEventListener('click', () => {
        byId('tfCpAccDropMenu')?.classList.add('hidden');
        byId('tfCpFooterBatchMenu')?.classList.add('hidden');
        document.querySelectorAll('[data-tf-cp-vismenu]').forEach((m) => m.classList.add('hidden'));
    });
    byId('tfCpChkAll')?.addEventListener('change', (e) => {
        const rows = cpFilteredItems();
        if (e.target.checked) rows.forEach((r) => cpState.selected.add(r.aweme_id));
        else rows.forEach((r) => cpState.selected.delete(r.aweme_id));
        renderCheckPostModal();
    });
    const cpCountInput = byId('tfCpSelectCount');
    function setCheckPostSelectCount(count) {
        cpState.selectCount = Math.max(0, Math.min(100000, count));
        cpCountInput.value = cpState.selectCount || '';
        updateCpSelectionButton();
    }
    function stepCheckPostSelectCount(step) {
        const entered = cpCountInput.value;
        setCheckPostSelectCount((entered ? Number(entered) : cpState.selectCount) + step);
    }
    cpCountInput?.addEventListener('focus', () => { cpCountInput.value = ''; });
    cpCountInput?.addEventListener('input', () => {
        cpCountInput.value = cpCountInput.value.replace(/[^0-9]/g, '');
    });
    cpCountInput?.addEventListener('blur', () => {
        setCheckPostSelectCount(cpCountInput.value ? Number(cpCountInput.value) : cpState.selectCount);
    });
    cpCountInput?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === 'Escape') {
            event.preventDefault();
            if (event.key === 'Escape') cpCountInput.value = '';
            cpCountInput.blur();
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            stepCheckPostSelectCount(event.key === 'ArrowUp' ? 1 : -1);
        }
    });
    byId('tfCpCountSpin')?.querySelectorAll('[data-tf-cp-step]').forEach(button => {
        button.onclick = () => stepCheckPostSelectCount(Number(button.dataset.tfCpStep));
    });
    byId('tfCpSelectAllBtn')?.addEventListener('click', async () => {
        if (cpState.loading || cpState.selecting) return;
        const state = cpState.coverLoads;
        const channelId = cpState.channelId;
        const requested = cpState.selectCount;
        cpState.selecting = true;
        updateCpSelectionButton();
        try {
            const seenCursors = new Set();
            while (requested > cpFilteredItems().length && cpState.hasMore && !seenCursors.has(cpState.nextCursor)) {
                seenCursors.add(cpState.nextCursor);
                await openCheckPostModal(channelId, true);
                if (state !== cpState.coverLoads) return;
            }
            const rows = cpFilteredItems();
            const targets = requested ? rows.slice(0, requested) : rows;
            const allSelected = cpState.selected.size === targets.length
                && targets.every(item => cpState.selected.has(item.aweme_id));
            cpState.selected = new Set(allSelected ? [] : targets.map(item => item.aweme_id));
        } finally {
            if (state === cpState.coverLoads) {
                cpState.selecting = false;
                renderCheckPostModal();
            }
        }
    });
    byId('tfCpQuickAppealBtn')?.addEventListener('click', async () => {
        const qaBtn = byId('tfCpQuickAppealBtn');
        if (qaBtn && qaBtn.disabled) return;
        const eligible = cpState.items.filter((x) => !x.penalty_check && x.shadowban && ![1, 2, 3].includes(Number(x.appeal_status || 0)));
        const selectedFyp = eligible.filter((x) => cpState.selected.has(x.aweme_id));
        const targets = selectedFyp.length ? selectedFyp : eligible;
        if (!targets.length) return toast('Không có video bị mất FYP nào cần gửi kháng nghị nhanh.', 'warn');
        if (!confirm(`Gửi kháng nghị nhanh cho ${targets.length} video bị mất FYP?`)) return;
        try {
            const r = await withOverlay('Đang gửi kháng nghị hàng loạt...', `${targets.length} video`, () => apiCmd('post_batch_appeal', {
                channel_id: cpState.channelId,
                items: targets.map((t) => ({ aweme_id: t.aweme_id, penalty_id: t.penalty_id || '0' })),
                reason_text: 'This video is original edited content and follows TikTok Community Guidelines. Please review again.',
            }, 90));
            const okSet = new Set(r.ok_ids || []);
            cpState.items.forEach((x) => { if (okSet.has(x.aweme_id)) x.appeal_status = 2; });
            toast(`Kháng nghị nhanh xong: ${okSet.size}/${r.total || targets.length} video thành công!`, okSet.size > 0 ? 'success' : 'warn');
            renderCheckPostModal();
        } catch (e) { toast(e.message, 'error'); }
    });
    byId('tfCpFooterBatchBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        byId('tfCpFooterBatchMenu')?.classList.toggle('hidden');
    });
    byId('tfCpBatchClear')?.addEventListener('click', () => { cpState.selected.clear(); renderCheckPostModal(); });
    byId('tfCpBulkBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        byId('tfCpBulkMenu')?.classList.toggle('hidden');
    });
    document.addEventListener('click', () => byId('tfCpBulkMenu')?.classList.add('hidden'));

    // Batch Action Bar (selected videos)
    document.querySelectorAll('[data-tf-cp-batch]').forEach((b) => {
        b.onclick = async () => {
            const ids = Array.from(cpState.selected, String);
            if (!ids.length) return toast('Hãy tích chọn ít nhất 1 video trước.', 'warn');
            const act = b.getAttribute('data-tf-cp-batch');
            byId('tfCpFooterBatchMenu')?.classList.add('hidden');
            if (act === 'delete') {
                if (!confirm(`Xoá vĩnh viễn ${ids.length} video đã chọn?`)) return;
                await runCheckPostRowAction(ids);
            } else if (act.startsWith('vis:')) {
                await runCheckPostRowAction(ids, Number(act.split(':')[1]));
            }
        };
    });

    // Full-Channel Actions (runs across ALL videos on channel without selecting checkboxes!)
    document.querySelectorAll('[data-tf-cp-full]').forEach((b) => {
        b.onclick = async () => {
            if (cpState.mutation || cpState.loading) return toast('Đang xử lý bảng video, vui lòng chờ.', 'warn');
            byId('tfCpBulkMenu')?.classList.add('hidden');
            const code = Number(b.getAttribute('data-tf-cp-full'));
            const labels = { 1: 'Công khai TOÀN BỘ video', 2: 'Ẩn (Riêng tư) TOÀN BỘ video', 3: 'Chuyển Bạn bè TOÀN BỘ video', 4: 'XOÁ SẠCH TOÀN BỘ video' };
            if (!confirm(`Xác nhận ${labels[code]} trên kênh ${cpState.user?.username || ''}?`)) return;
            try {
                toast(`⏳ Đang chạy ${labels[code]} trên toàn kênh…`, 'info');
                const r = await apiCmd('post_full_channel', { channel_id: cpState.channelId, action_code: code }, 180);
                toast(`✅ Hoàn tất ${labels[code]}: ${(r.ok_ids || []).length}/${r.total || 0} video!`, 'success');
                openCheckPostModal(cpState.channelId, false);
            } catch (e) { toast(e.message, 'error'); }
        };
    });

    // ── Direct Check Buttons ────────────────────────────────────────────
    async function openCheckUserModal(cid) {
        const lbl = channelLabelById(cid);
        const r = await withOverlay('Đang kiểm tra thông tin User...', lbl, () => apiCmd('direct_check', { mode: 'user', channel_ids: [cid] }, 35));
        const s = r.summary || {};
        const countryCode = regionCodeFromId(s.country);
        const countryName = countryCode && typeof Intl.DisplayNames === 'function'
            ? new Intl.DisplayNames(['vi'], { type: 'region', fallback: 'none' }).of(countryCode.toUpperCase()) || s.country_name || s.country
            : s.country_name || s.country || '—';
        toast(s.status_msg || `Hoàn tất Check User cho ${s.username || lbl}.`, s.status_msg ? 'warn' : 'success');
        const uname = String(s.username || lbl).startsWith('@') ? (s.username || lbl) : `@${s.username || lbl}`;
        const cpBtn = (val) => `<button type="button" data-tf-copy-txt="${esc(val || '')}" title="Sao chép" class="w-8 h-8 rounded-lg bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-slate-300 hover:text-white flex items-center justify-center shrink-0"><i class="fa-regular fa-copy text-xs"></i></button>`;
        showDesktopModal('max-w-[440px]', `
            <div class="rounded-2xl border border-slate-700/80 bg-[#0d111d] text-xs text-slate-200 shadow-2xl overflow-hidden">
                <div class="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
                    <div class="flex items-center gap-3 min-w-0">
                        <div class="w-10 h-10 rounded-xl bg-[#16213e] border border-blue-500/40 flex items-center justify-center text-sky-400 text-lg shrink-0"><i class="fa-solid fa-fingerprint"></i></div>
                        <div class="min-w-0">
                            <div class="text-sm font-extrabold text-white">Check user</div>
                            <div class="text-xs font-bold text-amber-400 truncate">${esc(uname)}</div>
                        </div>
                    </div>
                    <div class="flex items-center gap-1.5">
                        <button type="button" id="tfUserRefreshBtn" title="Làm mới" class="w-8 h-8 rounded-lg bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-slate-300 hover:text-white flex items-center justify-center"><i class="fa-solid fa-rotate text-xs"></i></button>
                        <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-8 h-8 rounded-lg bg-slate-800/80 hover:bg-rose-600 border border-slate-700 text-slate-300 hover:text-white flex items-center justify-center"><i class="fa-solid fa-xmark text-sm"></i></button>
                    </div>
                </div>
                <div class="p-4 space-y-2.5">
                    <!-- TÊN HIỂN THỊ -->
                    <div class="rounded-xl border border-blue-500/35 bg-[#12182b] p-3 space-y-2">
                        <div class="text-[10.5px] font-extrabold text-amber-400 uppercase tracking-wider flex items-center gap-1.5"><i class="fa-regular fa-user"></i><span>TÊN HIỂN THỊ</span></div>
                        <div class="flex items-center gap-2">
                            <input id="tfUserNewNick" value="${esc(s.nickname || '')}" class="flex-1 min-w-0 rounded-xl bg-[#0b1020] border border-blue-500/50 px-3 py-2 text-xs font-bold text-white outline-none focus:border-sky-400" />
                            <button type="button" id="tfUserSaveNick" class="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-extrabold text-xs flex items-center gap-1.5 shrink-0"><i class="fa-solid fa-pen text-[10px]"></i><span>Đổi tên</span></button>
                        </div>
                    </div>
                    <!-- USERNAME -->
                    <div class="rounded-xl border border-slate-800 bg-[#131826] px-3.5 py-2.5 flex items-center justify-between gap-2.5">
                        <div class="flex items-center gap-3 min-w-0">
                            <div class="w-9 h-9 rounded-lg bg-pink-950/60 border border-pink-500/30 text-pink-400 flex items-center justify-center font-black text-base shrink-0">@</div>
                            <div class="min-w-0">
                                <div class="text-[10px] font-extrabold text-amber-400 uppercase">USERNAME (@HANDLE)</div>
                                <div class="text-xs font-extrabold text-white truncate">${esc(uname)}</div>
                            </div>
                        </div>
                        ${cpBtn(uname)}
                    </div>
                    <!-- EMAIL -->
                    <div class="rounded-xl border border-slate-800 bg-[#131826] px-3.5 py-2.5 flex items-center justify-between gap-2.5">
                        <div class="flex items-center gap-3 min-w-0">
                            <div class="w-9 h-9 rounded-lg bg-blue-950/60 border border-blue-500/30 text-sky-400 flex items-center justify-center shrink-0"><i class="fa-regular fa-envelope text-sm"></i></div>
                            <div class="min-w-0">
                                <div class="text-[10px] font-extrabold text-amber-400 uppercase">EMAIL</div>
                                <div class="text-xs font-extrabold text-white truncate">${esc(s.email || '—')}</div>
                            </div>
                        </div>
                        ${cpBtn(s.email || '')}
                    </div>
                    <!-- NGÀY TẠO & SĐT -->
                    <div class="grid grid-cols-2 gap-2.5">
                        <div class="rounded-xl border border-slate-800 bg-[#131826] px-3 py-2.5 flex items-center gap-2.5">
                            <div class="w-8 h-8 rounded-lg bg-amber-950/50 border border-amber-500/30 text-amber-400 flex items-center justify-center shrink-0"><i class="fa-regular fa-calendar text-xs"></i></div>
                            <div class="min-w-0">
                                <div class="text-[10px] font-extrabold text-amber-400 uppercase">NGÀY TẠO</div>
                                <div class="text-xs font-extrabold text-white">${esc(s.create_time || '—')}</div>
                            </div>
                        </div>
                        <div class="rounded-xl border border-slate-800 bg-[#131826] px-3 py-2.5 flex items-center gap-2.5">
                            <div class="w-8 h-8 rounded-lg bg-amber-950/50 border border-amber-500/30 text-amber-400 flex items-center justify-center shrink-0"><i class="fa-solid fa-phone text-xs"></i></div>
                            <div class="min-w-0">
                                <div class="text-[10px] font-extrabold text-amber-400 uppercase">SĐT</div>
                                <div class="text-xs font-bold ${s.mobile && s.mobile !== 'chưa gắn' ? 'text-white' : 'text-slate-400'} truncate">${esc(s.mobile || 'chưa gắn')}</div>
                            </div>
                        </div>
                    </div>
                    <!-- QUỐC GIA -->
                    <div class="rounded-xl border border-slate-800 bg-[#131826] px-3.5 py-2.5 flex items-center gap-3">
                        <div class="w-9 h-9 rounded-lg bg-sky-950/60 border border-sky-500/30 text-sky-400 flex items-center justify-center shrink-0"><i class="fa-solid fa-globe text-sm"></i></div>
                        <div class="min-w-0">
                            <div class="text-[10px] font-extrabold text-amber-400 uppercase">QUỐC GIA</div>
                            <div class="inline-flex items-center gap-1.5 text-xs font-extrabold text-white">${regionFlagImg(countryCode, 'w-4 h-3', '')}<span>${esc(countryName)}</span></div>
                        </div>
                    </div>
                    <!-- UID -->
                    <div class="rounded-xl border border-slate-800 bg-[#131826] px-3.5 py-2.5 flex items-center justify-between gap-2.5">
                        <div class="flex items-center gap-3 min-w-0">
                            <div class="w-9 h-9 rounded-lg bg-blue-950/60 border border-blue-500/30 text-sky-400 flex items-center justify-center shrink-0"><i class="fa-solid fa-fingerprint text-sm"></i></div>
                            <div class="min-w-0">
                                <div class="text-[10px] font-extrabold text-amber-400 uppercase">UID</div>
                                <div class="text-xs font-extrabold font-mono text-white truncate">${esc(s.uid || '—')}</div>
                            </div>
                        </div>
                        ${cpBtn(s.uid || '')}
                    </div>
                    <!-- ĐỔI NICKNAME LẦN CUỐI -->
                    <div class="rounded-xl border border-slate-800 bg-[#131826] px-3.5 py-2.5 flex items-center gap-3">
                        <div class="w-9 h-9 rounded-lg bg-emerald-950/60 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0"><i class="fa-solid fa-pen text-xs"></i></div>
                        <div class="min-w-0">
                            <div class="text-[10px] font-extrabold text-amber-400 uppercase">ĐỔI NICKNAME LẦN CUỐI</div>
                            <div class="text-xs font-bold text-slate-300">${esc(s.nickname_modify_time || '—')}</div>
                        </div>
                    </div>
                </div>
            </div>
        `);
        document.querySelectorAll('[data-tf-copy-txt]').forEach((btn) => {
            btn.onclick = () => {
                const v = btn.getAttribute('data-tf-copy-txt');
                if (!v || v === '—') return;
                navigator.clipboard?.writeText(v).catch(() => {});
                toast(`Đã sao chép: ${v}`, 'success');
            };
        });
        byId('tfUserRefreshBtn')?.addEventListener('click', () => openCheckUserModal(cid).catch((e) => toast(e.message, 'error')));
        byId('tfUserSaveNick')?.addEventListener('click', async () => {
            const nn = byId('tfUserNewNick').value.trim();
            if (!nn) return;
            try {
                const nr = await withOverlay('Đang đổi tên hiển thị...', uname, () => apiCmd('user_set_nickname', { channel_id: s.channel_id || cid, new_nickname: nn }));
                if (nr?.success) { toast('Đã đổi Nickname thành công!', 'success'); refreshState(false); }
                else toast(nr?.error || nr?.message || 'Đổi tên thất bại', 'error');
            } catch (e) { toast(e.message, 'error'); }
        });
    }

    const checkTooltips = {
        stats: ['↻ Lấy dữ liệu kênh', '#2dd4bf',
            ['Tương tác', 'Follower và tổng lượt thích toàn kênh'],
            ['Nội dung', 'Tổng số video và tổng lượt xem từ TikTok Studio'],
            ['View 30 ngày', 'Lượt xem trong 30 ngày từ Quỹ BKT']],
        bkt: ['💵 Check BKT', '#34d399',
            ['Quỹ BKT', 'Điều kiện tham gia và trạng thái hồ sơ'],
            ['Thanh toán', 'Số dư và trạng thái liên kết PayPal'],
            ['Tài khoản', 'Vi phạm và thông báo từ TikTok']],
        all: ['⚡ Check Tất Cả (Quét toàn diện API TikTok)', '#60a5fa',
            ['Thông tin kênh', 'Follower, lượt thích, số video, quốc gia đăng ký (Passport)'],
            ['Quỹ BKT (CRP)', 'View 30d, điều kiện và trạng thái xét duyệt'],
            ['Doanh thu', 'Số dư khả dụng ($Balance), doanh thu tháng ($Monthly)'],
            ['Bảo mật & Thuế', 'Xác minh danh tính (KYC), liên kết PayPal và số gậy vi phạm']],
        post: ['📌 Check Post (Quản lý video)', '#c084fc',
            ['Chỉ số video', 'Lượt xem, tim, bình luận và lượt chia sẻ'],
            ['Trạng thái', 'Công khai, Riêng tư và Bạn bè'],
            ['Kiểm tra lỗi', 'Shadowban, trùng lặp và án phạt VPCS 2'],
            ['Thao tác nhanh', 'Đổi quyền hiển thị hoặc xóa từng video và hàng loạt']],
        user: ['🪪 Check User (Chi tiết người dùng)', '#38bdf8',
            ['Thông tin cơ bản', 'Nickname, username, UID, SecUID, quốc gia và ngày tạo'],
            ['Đổi tên kênh', 'Cập nhật tên hiển thị TikTok trực tiếp']],
        balance: ['💰 Check Số Dư (Doanh thu & Rút tiền)', '#34d399',
            ['Tiền khả dụng', 'Số dư có thể rút ($Balance)'],
            ['Tiền đang chờ', 'Doanh thu tháng đang xử lý ($Monthly)']],
    };
    const actionTooltips = {
        export_txt: ['📤 Xuất dữ liệu ra TXT', '#f472b6',
            ['Nội dung', 'Xuất thông tin tài khoản theo định dạng bạn chọn'],
            ['Phạm vi', 'Xuất các dòng đã chọn hoặc cả danh sách']],
        assign_group: ['👥 Gán nhóm', '#2dd4bf', ['Phạm vi', 'Chuyển các tài khoản đã chọn vào nhóm']],
        assign_folder: ['📂 Gán folder', '#34d399', ['Phạm vi', 'Đặt thư mục upload cho các tài khoản đã chọn']],
    };
    function setToolbarTooltip(button, sections) {
        const [heading, color, ...rows] = sections;
        button.dataset.tip = heading;
        button.dataset.tipSections = JSON.stringify({ color, rows });
    }
    for (const [action, tip] of Object.entries(actionTooltips)) {
        document.querySelectorAll(`[data-tf-act="${action}"]`).forEach(button => setToolbarTooltip(button, tip));
    }
    const utilitiesTooltip = ['⚙️ Menu Tiện ích', '#fbbf24',
        ['Án phạt', 'Xem và kháng vi phạm, kiểm tra VPCS 2'],
        ['Quỹ BKT', 'Gửi duyệt hoặc thoát Quỹ BKT'],
        ['Doanh thu', 'Nguồn Traffic, thiết lập Payout và lịch sử giao dịch'],
        ['Bảo mật & Thuế', 'Tạo link KYC, kiểm tra KYC và Passport']];
    for (const id of ['tfBtnUtilitiesStats', 'tfBtnUtilitiesDash']) {
        const button = byId(id);
        if (button) setToolbarTooltip(button, utilitiesTooltip);
    }

    const checkLabels = {
        stats: 'Lấy dữ liệu', bkt: 'Check BKT', all: 'Check Tất Cả',
        balance: 'Check Số Dư', kyc: 'Check KYC & PTTT', passport: 'Check TT Passport',
    };
    const pendingChecks = new Map();

    function reportCheckCompletions(snap) {
        const agentId = latestState?.agent_id || snap.machine?.agent_id;
        for (const row of snap.logs || []) {
            if (row.channel_id !== 'system') continue;
            const match = /^Hoàn tất đợt Check (\w+) \((\d+)\/(\d+) kênh\)/u.exec(row.message || '');
            if (!match) continue;
            const mode = match[1].toLowerCase();
            const key = JSON.stringify([agentId, mode]);
            const pending = pendingChecks.get(key);
            if (!pending?.count || Number(match[3]) !== pending.count) continue;
            if (row.check_job_id ? row.check_job_id !== pending.jobId : pending.requiresJobId || Number(row.ts) <= pending.after) continue;
            const done = Number(match[2]);
            pendingChecks.delete(key);
            toast(`Hoàn tất ${checkLabels[mode]} cho ${done}/${pending.count} kênh.`, done === pending.count ? 'success' : 'warn');
        }
    }

    async function runToolbarCheck(mode, ids) {
        const snap = latestState?.snapshot;
        const agentId = latestState?.agent_id || snap?.machine?.agent_id;
        const currentAgent = snap?.capabilities?.bkt_keeps_stats === true;
        if (mode === 'bkt' && !currentAgent) {
            return toast('Hãy mở lại TikFlow Web Agent để chạy Check BKT với bản giữ số liệu.', 'warn');
        }
        const key = JSON.stringify([agentId, mode]);
        const label = checkLabels[mode];
        if (pendingChecks.has(key)) return toast(`${label} đang chạy…`, 'info');
        const pending = {
            jobId: crypto.randomUUID(), count: 0, requiresJobId: currentAgent,
            after: Math.max(0, ...(snap?.logs || []).map(row => Number(row.ts) || 0)),
        };
        pendingChecks.set(key, pending);
        try {
            const result = await apiCmd('direct_check', { mode, channel_ids: ids, job_id: pending.jobId }, undefined, agentId);
            pending.count = result.count || ids.length;
            toast(`Đang chạy ${label} cho ${pending.count} kênh…`, 'info');
            if (latestState?.snapshot) reportCheckCompletions(latestState.snapshot);
            void refreshState(false);
        } catch (error) {
            pendingChecks.delete(key);
            toast(error.message, 'error');
        }
    }

    document.querySelectorAll('[data-tf-check]').forEach((b) => {
        const mode = b.getAttribute('data-tf-check');
        if (checkTooltips[mode]) setToolbarTooltip(b, checkTooltips[mode]);
        b.onclick = async () => {
            const ids = targetChannelIdsForAction(false);
            if (!ids.length) {
                if (mode === 'all') {
                    const allIds = targetChannelIdsForAction(true);
                    if (!allIds.length) return toast('Nhóm hiện tại chưa có tài khoản nào để check!', 'warn');
                    const groupLabel = (byId('tfDashGroupText')?.textContent || 'Tất cả').trim();
                    showDesktopModal('max-w-[440px]', `
                        <div class="rounded-2xl border border-indigo-400/45 bg-[#121622] p-5 space-y-4 text-xs text-slate-200 shadow-2xl">
                            <div class="flex items-center justify-between gap-3">
                                <div class="flex items-center gap-2.5">
                                    <div class="w-9 h-9 rounded-xl bg-blue-500/20 border border-blue-400/40 flex items-center justify-center text-amber-300 text-base">⚡</div>
                                    <h3 class="text-base font-black text-white">Xác nhận Check Tất Cả</h3>
                                </div>
                                <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-slate-800 hover:bg-rose-600 text-white font-bold">×</button>
                            </div>
                            <p class="text-[13px] text-slate-200 leading-relaxed">
                                Bạn chưa chọn tài khoản nào. Xác nhận chạy <b>Check Tất Cả</b> cho toàn bộ
                                <b class="text-amber-300">${allIds.length} kênh</b> trong nhóm
                                <b class="text-cyan-300">${esc(groupLabel)}</b>?
                            </p>
                            <div class="flex items-center justify-end gap-2.5 pt-1">
                                <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 hover:brightness-125 hover:scale-105 hover:shadow-lg hover:shadow-slate-500/30 active:scale-95 border border-slate-500 hover:border-slate-300 text-white font-bold text-xs transition-all duration-150 cursor-pointer">Hủy</button>
                                <button type="button" id="tfConfirmCheckAllBtn" class="px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 hover:brightness-125 hover:scale-105 hover:shadow-xl hover:shadow-blue-500/45 active:scale-95 border border-sky-300/60 hover:border-white/80 text-white font-extrabold text-xs shadow transition-all duration-150 cursor-pointer">⚡ Xác nhận Check Tất Cả</button>
                            </div>
                        </div>
                    `);
                    const okBtn = byId('tfConfirmCheckAllBtn');
                    if (okBtn) {
                        okBtn.onclick = async () => {
                            byId('tfModalCheckResult')?.classList.add('hidden');
                            try {
                                await runToolbarCheck('all', allIds);
                            } catch (e) {
                                toast(e.message, 'error');
                            }
                        };
                    }
                    return;
                }
                return toast('Vui lòng click chọn ít nhất 1 tài khoản trong bảng trước!', 'warn');
            }
            try {
                if (mode === 'post') return await openCheckPostModal(ids[0], false);
                if (mode === 'user') return await openCheckUserModal(ids[0]);
                await runToolbarCheck(mode, ids);
            } catch (e) {
                toast(e.message, 'error');
            }
        };
    });

    // ── Pure Web Utility Modals (1:1 DESKTOP APP SCREENSHOTS 3-9) ───────
    async function renderTrafficModal(cid, days = 7) {
        const lbl = channelLabelById(cid);
        const r = await withOverlay(`Đang tải Nguồn Traffic (${days} ngày)...`, lbl, () => apiCmd('utility_action', { kind: 'traffic', channel_id: cid, days }, 35));
        const rawSources = r.sources || [];
        const findPct = (keys) => {
            for (const s of rawSources) {
                const nm = String(s.name || s.source || s.key || '').toLowerCase();
                if (keys.some((k) => nm.includes(k))) {
                    const v = Number(s.percent ?? s.value ?? 0);
                    return v <= 1 && v > 0 ? Math.round(v * 1000) / 10 : Math.round(v * 10) / 10;
                }
            }
            return 0;
        };
        const fixedRows = [
            { label: 'Dành cho bạn (For You)', dot: 'bg-blue-500', bar: 'bg-blue-500', pct: findPct(['for you', 'fyp', 'dành cho bạn']) },
            { label: 'Đang theo dõi (Follow)', dot: 'bg-violet-500', bar: 'bg-violet-500', pct: findPct(['follow', 'theo dõi']) },
            { label: 'Hồ sơ cá nhân (Profile)', dot: 'bg-amber-500', bar: 'bg-amber-500', pct: findPct(['profile', 'hồ sơ']) },
            { label: 'Tìm kiếm (Search)', dot: 'bg-emerald-500', bar: 'bg-emerald-500', pct: findPct(['search', 'tìm kiếm']) },
            { label: 'Âm thanh (Sound)', dot: 'bg-rose-500', bar: 'bg-rose-500', pct: findPct(['sound', 'âm thanh', 'music']) },
        ];
        const hasAny = fixedRows.some((x) => x.pct > 0);
        const dayBtns = [7, 28, 60].map((d) => `<button type="button" data-tf-tr-days="${d}" class="px-3.5 py-2 rounded-xl text-xs font-extrabold transition ${days === d ? 'bg-blue-600 text-white shadow' : 'bg-[#171c2b] hover:bg-slate-800 border border-slate-700 text-slate-300'}">${d} ngày qua</button>`).join('');
        showDesktopModal('max-w-[460px]', `
            <div class="rounded-2xl border border-slate-700/80 bg-[#0d111d] text-xs text-slate-200 shadow-2xl overflow-hidden">
                <div class="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
                    <div class="flex items-center gap-3">
                        <div class="w-10 h-10 rounded-xl bg-[#16213e] border border-blue-500/40 flex items-center justify-center text-sky-400 text-lg"><i class="fa-solid fa-globe"></i></div>
                        <div>
                            <div class="text-sm font-extrabold text-white">Nguồn Traffic</div>
                            <div class="text-xs font-bold text-amber-400">${esc(r.channel)}</div>
                        </div>
                    </div>
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-8 h-8 rounded-lg bg-slate-800/80 hover:bg-rose-600 border border-slate-700 text-slate-300 hover:text-white flex items-center justify-center"><i class="fa-solid fa-xmark text-sm"></i></button>
                </div>
                <div class="p-5 space-y-4">
                    <div class="flex items-center gap-2 flex-wrap">
                        <span class="text-slate-300 font-bold mr-1">Mốc thời gian:</span>
                        ${dayBtns}
                    </div>
                    ${!hasAny ? `<div class="rounded-xl border border-amber-500/45 bg-amber-950/35 px-3.5 py-2.5 text-amber-300 font-semibold leading-relaxed">⚠️ TikTok chưa cập nhật số liệu Traffic cho kênh này trong khoảng thời gian đã chọn.</div>` : ''}
                    <div class="space-y-3.5 pt-1">
                        ${fixedRows.map((row) => `
                            <div class="space-y-1.5">
                                <div class="flex items-center justify-between text-xs">
                                    <span class="flex items-center gap-2 font-semibold text-slate-100"><span class="w-2.5 h-2.5 rounded-full ${row.dot}"></span><span>${row.label}</span></span>
                                    <span class="font-extrabold text-white font-mono">${row.pct.toFixed(1)}%</span>
                                </div>
                                <div class="w-full h-2 rounded-full bg-slate-800 overflow-hidden"><div class="h-full rounded-full ${row.bar}" style="width:${Math.min(100, row.pct)}%"></div></div>
                            </div>
                        `).join('')}
                    </div>
                    <div class="pt-2 flex justify-center">
                        <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-10 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-extrabold text-xs shadow">OK</button>
                    </div>
                </div>
            </div>
        `);
        document.querySelectorAll('[data-tf-tr-days]').forEach((btn) => {
            btn.onclick = () => renderTrafficModal(cid, Number(btn.getAttribute('data-tf-tr-days'))).catch((e) => toast(e.message, 'error'));
        });
    }

    async function renderTransactionsModal(cid) {
        const lbl = channelLabelById(cid);
        const r = await withOverlay('Đang kết nối TikTok One Wallet...', lbl, () => apiCmd('utility_action', { kind: 'transactions', channel_id: cid }, 35));
        const d = r.data || {};
        const list = d.items || d.records || d.transactions || d.data?.records || [];
        const estCrp = d.estimated_balance || d.balance || (list.length ? `$${Number(d.total || 0).toFixed(2)}` : '. . .');
        const minPayout = d.min_payout || '$10.00';

        const drawRows = (q = '') => {
            const ql = q.trim().toLowerCase();
            const filtered = list.filter((it) => !ql || JSON.stringify(it).toLowerCase().includes(ql));
            const tbody = byId('tfTxTbody');
            if (!tbody) return;
            if (!filtered.length) {
                tbody.innerHTML = `<tr><td colspan="5" class="p-10 text-center text-slate-400">Chưa có hoá đơn giao dịch / payout nào từ TikTok One Wallet.</td></tr>`;
            } else {
                tbody.innerHTML = filtered.map((it) => `
                    <tr class="border-b border-slate-800/80 hover:bg-slate-800/40">
                        <td class="p-2.5 text-slate-200">${esc(it.period || it.date || it.create_time || '—')}</td>
                        <td class="p-2.5 font-mono text-sky-300">${esc(it.bill_id || it.id || '—')}</td>
                        <td class="p-2.5 text-white font-semibold">${esc(it.title || it.bill_title || it.desc || 'Creator Rewards')}</td>
                        <td class="p-2.5 font-mono font-extrabold text-emerald-300">${esc(it.amount || it.money || '—')}</td>
                        <td class="p-2.5 text-amber-300 font-bold">${esc(it.status_text || it.status || '—')}</td>
                    </tr>
                `).join('');
            }
        };

        showDesktopModal('max-w-4xl', `
            <div class="rounded-2xl border border-slate-700/80 p-5 space-y-4 text-xs text-slate-200 shadow-2xl" style="background:linear-gradient(155deg,#151c1b 0%,#141a24 55%,#211b19 100%);">
                <div class="flex items-start justify-between gap-3">
                    <div class="flex items-center gap-3">
                        <div class="w-11 h-11 rounded-xl bg-[#162742] border border-sky-500/40 flex items-center justify-center text-sky-400 text-xl"><i class="fa-regular fa-credit-card"></i></div>
                        <div>
                            <div class="text-base font-black text-white">Lịch Sử Giao Dịch &amp; Nhận Tiền Hàng Tháng (Payout)</div>
                            <div class="text-xs text-slate-300">User: <b class="text-amber-400">${esc(r.channel)}</b> · Tự động đồng bộ các đợt thanh toán (ngày 15), thuế và trạng thái rút tiền từ TikTok One Wallet</div>
                        </div>
                    </div>
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-8 h-8 rounded-lg bg-slate-800 hover:bg-rose-600 text-white font-bold">×</button>
                </div>
                <div class="rounded-xl border border-slate-600/60 bg-[#1a2232]/90 px-5 py-3.5 grid grid-cols-1 sm:grid-cols-4 gap-3 items-center text-center">
                    <div><div class="text-[10px] font-bold text-slate-400 uppercase">DOANH THU ƯỚC TÍNH (CRP):</div><div class="text-base font-black text-emerald-400 mt-1">${esc(estCrp)}</div></div>
                    <div><div class="text-[10px] font-bold text-slate-400 uppercase">KỲ THANH TOÁN TIẾP THEO:</div><div class="text-sm font-extrabold text-sky-400 mt-1">Ngày 15 hàng tháng</div></div>
                    <div><div class="text-[10px] font-bold text-slate-400 uppercase">MỨC RÚT TỐI THIỂU:</div><div class="text-base font-black text-white mt-1">${esc(minPayout)}</div></div>
                    <div class="flex justify-end"><button type="button" id="tfTxReloadBtn" class="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-extrabold text-xs flex items-center gap-1.5 shadow"><i class="fa-solid fa-rotate"></i><span>Tải lại</span></button></div>
                </div>
                <div class="flex items-center gap-2">
                    <div class="relative flex-1">
                        <i class="fa-solid fa-magnifying-glass text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"></i>
                        <input id="tfTxSearch" placeholder="Lọc theo Bill ID hoặc từ khoá (tuỳ chọn — danh sách tự động tải bên dưới)..." class="w-full rounded-xl bg-[#182132] border border-slate-600/70 pl-9 pr-3 py-2.5 text-xs text-white outline-none focus:border-sky-400" />
                    </div>
                    <button type="button" id="tfTxFilterBtn" class="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-extrabold text-xs">Lọc</button>
                </div>
                <div class="rounded-xl border border-slate-700/80 bg-[#182030] overflow-x-auto max-h-64 overflow-y-auto custom-scrollbar">
                    <table class="w-full text-left border-collapse text-xs">
                        <thead class="bg-[#232c3d] text-amber-300 text-[11px] font-extrabold uppercase">
                            <tr>
                                <th class="p-3">KỲ THANH TOÁN</th>
                                <th class="p-3">MÃ GIAO DỊCH (BILL ID)</th>
                                <th class="p-3">KHOẢN MỤC</th>
                                <th class="p-3">SỐ TIỀN</th>
                                <th class="p-3">TRẠNG THÁI</th>
                            </tr>
                        </thead>
                        <tbody id="tfTxTbody"></tbody>
                    </table>
                </div>
                <div class="text-center text-xs text-slate-300 font-semibold">${list.length ? `Đã đồng bộ ${list.length} hoá đơn từ TikTok One Wallet.` : (d.error || d.message || 'Không có hoá đơn giao dịch nào trên tài khoản này.')}</div>
            </div>
        `);
        drawRows('');
        byId('tfTxFilterBtn')?.addEventListener('click', () => drawRows(byId('tfTxSearch')?.value || ''));
        byId('tfTxSearch')?.addEventListener('input', (e) => drawRows(e.target.value));
        byId('tfTxReloadBtn')?.addEventListener('click', () => renderTransactionsModal(cid).catch((e) => toast(e.message, 'error')));
    }

    async function renderAppealModal(cid) {
        const lbl = channelLabelById(cid);
        const r = await withOverlay('Đang tải danh sách vi phạm...', lbl, () => apiCmd('utility_action', { kind: 'appeal', channel_id: cid }, 35));
        const d = r.data || {};
        const items = d.violations || d.items || d.check_violations?.items || d.records || [];
        let tab = 'video';
        let selectedVid = items.length ? String(items[0].video_id || items[0].aweme_id || items[0].vid || items[0].id || '') : '';

        const syncSubmitBtn = () => {
            const btn = byId('tfApSubmitBtn');
            if (!btn) return;
            const canSubmit = tab === 'channel' || (items.length > 0 && Boolean(selectedVid));
            btn.disabled = !canSubmit;
            btn.title = canSubmit ? '' : 'Không có video vi phạm để kháng';
            btn.className = canSubmit
                ? 'px-4 py-2 rounded-xl bg-gradient-to-r from-red-500 to-orange-500 hover:brightness-110 border border-amber-300/50 text-white font-extrabold text-xs'
                : 'px-4 py-2 rounded-xl bg-slate-700/70 border border-slate-600 text-slate-400 font-extrabold text-xs cursor-not-allowed opacity-60';
        };

        const renderBox = () => {
            const box = byId('tfApListBox');
            if (!box) return;
            if (tab === 'channel') {
                box.innerHTML = `<div class="p-6 text-center text-slate-200 font-semibold">Kháng nghị trực tiếp trạng thái kênh <b class="text-amber-300">${esc(r.channel)}</b> (gậy kênh / hạn chế tính năng).</div>`;
                syncSubmitBtn();
                return;
            }
            if (!items.length) {
                box.innerHTML = `<div class="p-8 text-center text-white font-semibold">Không có video vi phạm.</div>`;
                syncSubmitBtn();
                return;
            }
            box.innerHTML = items.map((v, i) => {
                const vid = String(v.video_id || v.aweme_id || v.vid || v.id || '');
                const on = vid && vid === selectedVid;
                return `<button type="button" data-tf-ap-vid="${esc(vid)}" class="w-full text-left p-2.5 rounded-lg border transition ${on ? 'border-orange-400 bg-orange-950/50' : 'border-slate-700 bg-slate-900/60 hover:bg-slate-800/80'}"><div class="font-bold text-rose-300">#${i + 1} ${esc(v.title || v.reason || (v.is_fyp_restricted ? 'Mất FYP' : v.type) || 'Vi phạm')}</div><div class="text-[11px] text-slate-300">${esc(v.description || v.desc || v.create_time || vid)}</div></button>`;
            }).join('');
            box.querySelectorAll('[data-tf-ap-vid]').forEach((b) => {
                b.onclick = () => { selectedVid = b.getAttribute('data-tf-ap-vid'); renderBox(); };
            });
            syncSubmitBtn();
        };

        showDesktopModal('max-w-[560px]', `
            <div class="rounded-2xl border border-indigo-400/45 p-5 space-y-3.5 text-xs text-slate-200 shadow-2xl" style="background:linear-gradient(155deg,#251461 0%,#19255a 55%,#143c5e 100%);">
                <div class="flex items-center justify-between">
                    <div class="text-base font-black text-white">Kháng nội dung · <span class="text-amber-300">${esc(r.channel)}</span></div>
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-white/10 hover:bg-rose-600 text-white font-bold">×</button>
                </div>
                <div class="flex items-center gap-2">
                    <button type="button" id="tfApTabVid" class="px-4 py-2 rounded-xl font-extrabold text-xs bg-gradient-to-r from-orange-500 to-amber-500 text-white border-2 border-white/80 flex items-center gap-1.5 shadow"><i class="fa-solid fa-play"></i><span>Video (${items.length})</span></button>
                    <button type="button" id="tfApTabCh" class="px-4 py-2 rounded-xl font-bold text-xs bg-white/10 hover:bg-white/15 border border-white/15 text-slate-200 flex items-center gap-1.5"><i class="fa-regular fa-id-card"></i><span>Kênh</span></button>
                </div>
                <div class="rounded-xl border border-sky-400/50 bg-[#14375a]/75 p-2">
                    <div id="tfApListBox" class="rounded-lg border border-sky-400/40 bg-[#173f63]/80 max-h-40 overflow-y-auto custom-scrollbar space-y-1.5"></div>
                </div>
                <div class="space-y-1.5">
                    <div class="text-slate-100 font-bold">Dạng kháng / nội dung đơn</div>
                    <input type="hidden" id="tfApPresetReason" value="This video is original edited content and does not violate TikTok Community Guidelines. Please review again." />
                    <button type="button" id="tfApPresetBtn" class="w-full rounded-xl bg-[#184870] hover:bg-[#1e5787] border border-sky-400/60 px-3.5 py-2.5 text-amber-300 font-semibold flex items-center justify-between gap-2 transition cursor-pointer">
                        <span id="tfApPresetDisp" class="truncate">Nội dung nguyên bản / Không vi phạm</span>
                        <i class="fa-solid fa-chevron-down text-[10px] text-sky-200 shrink-0"></i>
                    </button>
                </div>
                <textarea id="tfApCustomDesc" rows="4" placeholder="Nhập nội dung kháng riêng cho video hoặc kênh đã chọn..." class="w-full rounded-xl bg-[#164266]/90 border border-sky-400/55 p-3 text-xs text-white placeholder-slate-300/70 outline-none"></textarea>
                <div id="tfAppealMsg" class="text-xs font-bold"></div>
                <div class="flex items-center justify-end gap-2 pt-1">
                    <button type="button" id="tfApRefreshBtn" class="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 border border-teal-300/50 text-white font-extrabold text-xs">Cập nhật</button>
                    <button type="button" id="tfApSubmitBtn" class="px-4 py-2 rounded-xl bg-gradient-to-r from-red-500 to-orange-500 hover:brightness-110 border border-amber-300/50 text-white font-extrabold text-xs">Gửi đơn kháng</button>
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 border border-sky-300/50 text-white font-extrabold text-xs">Hủy</button>
                </div>
            </div>
        `);
        renderBox();
        const apPresets = [
            { val: 'This video is original edited content and does not violate TikTok Community Guidelines. Please review again.', lbl: 'Nội dung nguyên bản / Không vi phạm' },
            { val: 'This appears to be a false positive automated moderation flag. All footage and audio are original.', lbl: 'Lỗi hệ thống nhận diện sai' },
            { val: 'We strictly follow all TikTok Community Guidelines and Creator Rewards rules. Please restore this content.', lbl: 'Tuân thủ nguyên tắc cộng đồng' },
        ];
        byId('tfApPresetBtn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const btn = e.currentTarget;
            const cur = byId('tfApPresetReason')?.value || apPresets[0].val;
            const html = apPresets.map((p, i) => `<button type="button" data-tf-ap-pk="${i}" class="tf-util-item ${cur === p.val ? 'active' : ''}"><span>${esc(p.lbl)}</span></button>`).join('');
            openCustomDropdown(btn, html, { align: 'center', minWidth: Math.round(btn.getBoundingClientRect().width), key: 'appeal:preset' });
            byId('tfCustomDropdownMenu')?.querySelectorAll('[data-tf-ap-pk]').forEach((opt) => {
                opt.onclick = (ev) => {
                    ev.stopPropagation();
                    const p = apPresets[Number(opt.getAttribute('data-tf-ap-pk'))];
                    if (p) {
                        if (byId('tfApPresetReason')) byId('tfApPresetReason').value = p.val;
                        if (byId('tfApPresetDisp')) byId('tfApPresetDisp').textContent = p.lbl;
                    }
                    closeFloatingMenus();
                };
            });
        });
        byId('tfApTabVid')?.addEventListener('click', () => {
            tab = 'video';
            byId('tfApTabVid').className = 'px-4 py-2 rounded-xl font-extrabold text-xs bg-gradient-to-r from-orange-500 to-amber-500 text-white border-2 border-white/80 flex items-center gap-1.5 shadow';
            byId('tfApTabCh').className = 'px-4 py-2 rounded-xl font-bold text-xs bg-white/10 hover:bg-white/15 border border-white/15 text-slate-200 flex items-center gap-1.5';
            renderBox();
        });
        byId('tfApTabCh')?.addEventListener('click', () => {
            tab = 'channel';
            byId('tfApTabCh').className = 'px-4 py-2 rounded-xl font-extrabold text-xs bg-gradient-to-r from-orange-500 to-amber-500 text-white border-2 border-white/80 flex items-center gap-1.5 shadow';
            byId('tfApTabVid').className = 'px-4 py-2 rounded-xl font-bold text-xs bg-white/10 hover:bg-white/15 border border-white/15 text-slate-200 flex items-center gap-1.5';
            renderBox();
        });
        byId('tfApRefreshBtn')?.addEventListener('click', () => renderAppealModal(cid).catch((e) => toast(e.message, 'error')));
        byId('tfApSubmitBtn')?.addEventListener('click', async () => {
            const desc = (byId('tfApCustomDesc')?.value.trim()) || (byId('tfApPresetReason')?.value || '');
            try {
                const sr = await withOverlay('Đang gửi đơn kháng nghị...', r.channel, () => apiCmd('utility_action', { kind: 'appeal', channel_id: cid, submit: true, description: desc, video_id: tab === 'video' ? selectedVid : '' }, 35));
                const ok = Boolean(sr?.data?.success);
                byId('tfAppealMsg').className = 'text-xs font-bold ' + (ok ? 'text-emerald-300' : 'text-amber-300');
                byId('tfAppealMsg').textContent = ok ? '✅ Đã gửi đơn kháng nghị thành công!' : (sr?.data?.error || sr?.data?.message || 'TikTok chưa chấp nhận yêu cầu.');
            } catch (e) { byId('tfAppealMsg').textContent = '❌ ' + e.message; }
        });
    }

    async function handleUtilityClick(kind, label, ids = targetChannelIdsForAction()) {
        if (!ids.length) return toast('Hãy chọn 1 kênh trước.', 'warn');
        const cid = ids[0];
        const lbl = channelLabelById(cid);
        try {
            if (kind === 'traffic') return await renderTrafficModal(cid, 7);
            if (kind === 'transactions') return await renderTransactionsModal(cid);
            if (kind === 'appeal') return await renderAppealModal(cid);

            if (kind === 'payout_threshold') {
                const r = await withOverlay('Đang mở cài đặt mức nhận tối thiểu...', lbl, () => apiCmd('utility_action', { kind, channel_id: cid }, 20));
                showDesktopModal('max-w-[380px]', `
                    <div class="rounded-2xl border border-slate-600/60 p-6 text-center space-y-4 text-xs text-slate-200 shadow-2xl" style="background:linear-gradient(155deg,#131b1a 0%,#141a20 55%,#271d18 100%);">
                        <div class="text-xl font-black text-white">Đặt mức nhận tối thiểu</div>
                        <div class="text-sm font-extrabold text-amber-400">User: ${esc(r.channel)}</div>
                        <p class="text-xs text-slate-300 leading-relaxed">Số tiền tối thiểu TikTok mới chuyển payout (đơn vị USD cho US, JPY cho JP...).</p>
                        <div class="flex justify-center">
                            <input id="tfPayoutInput" type="number" min="1" max="10000" value="1" class="w-28 text-center rounded-xl bg-[#1d2342] border-2 border-indigo-400/75 px-3 py-2 text-lg font-black text-white outline-none" />
                        </div>
                        <div class="grid grid-cols-2 gap-3 pt-1">
                            <button type="button" id="tfPayoutSubmit" class="py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-extrabold text-sm shadow">Đặt</button>
                            <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="py-2.5 rounded-xl bg-slate-600/80 hover:bg-slate-600 border border-slate-500 text-white font-extrabold text-sm">Huỷ</button>
                        </div>
                        <div id="tfPayoutMsg" class="text-xs font-bold"></div>
                    </div>
                `);
                byId('tfPayoutSubmit')?.addEventListener('click', async () => {
                    const val = Number(byId('tfPayoutInput').value || 1);
                    try {
                        const sr = await withOverlay('Đang cập nhật mức payout tối thiểu...', r.channel, () => apiCmd('utility_action', { kind: 'payout_threshold', channel_id: cid, threshold_val: val }, 30));
                        const ok = Boolean(sr?.result?.success);
                        byId('tfPayoutMsg').className = 'text-xs font-bold ' + (ok ? 'text-emerald-300' : 'text-rose-400');
                        byId('tfPayoutMsg').textContent = ok ? `✅ Đã đặt mức payout tối thiểu = ${val}!` : `❌ ${sr?.result?.error || sr?.result?.message || 'Thất bại'}`;
                    } catch (e) { byId('tfPayoutMsg').textContent = '❌ ' + e.message; }
                });
                return;
            }

            if (kind === 'kyc_link') {
                const r = await withOverlay('Đang chuẩn bị tạo Link KYC...', lbl, () => apiCmd('utility_action', { kind, channel_id: cid }, 20));
                showDesktopModal('max-w-[540px]', `
                    <div class="rounded-2xl border border-slate-600/60 p-5 space-y-3.5 text-xs text-slate-200 shadow-2xl" style="background:linear-gradient(155deg,#131d1c 0%,#141a24 55%,#231c19 100%);">
                        <div class="flex items-start justify-between gap-3">
                            <div class="flex items-center gap-3">
                                <div class="w-11 h-11 rounded-xl bg-[#162742] border border-sky-500/40 flex items-center justify-center text-sky-400 text-xl"><i class="fa-regular fa-id-card"></i></div>
                                <div>
                                    <div class="text-base font-black text-white">Tạo Link KYC Xác Minh Danh Tính</div>
                                    <div class="text-xs text-slate-300">User: <b class="text-amber-400">${esc(r.channel)}</b> · Tạo link chụp ảnh giấy tờ duyệt nhận tiền</div>
                                </div>
                            </div>
                            <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-slate-800 hover:bg-rose-600 text-white font-bold">×</button>
                        </div>
                        <div class="rounded-xl border border-teal-500/45 bg-teal-950/35 px-3.5 py-2.5 font-mono text-xs text-sky-300">Proxy: ${esc(r.proxy || 'Direct')}</div>
                        <div class="rounded-xl border border-slate-600/60 bg-[#1a2232]/85 p-3.5 space-y-2.5">
                            <div class="text-[11px] font-extrabold text-amber-300 uppercase">CHỌN LOẠI GIẤY TỜ XÁC MINH (DOCUMENT TYPE)</div>
                            <div class="flex items-center gap-2.5">
                                <input type="hidden" id="tfKycDocType" value="ID_CARD" />
                                <button type="button" id="tfKycDocBtn" class="flex-1 min-w-0 rounded-xl bg-[#272048]/85 hover:bg-[#312859] border border-sky-400/55 px-3.5 py-2.5 text-xs text-white font-semibold flex items-center justify-between gap-2 transition cursor-pointer">
                                    <span id="tfKycDocDisp" class="inline-flex items-center gap-2 truncate"><i class="fa-regular fa-id-card text-sky-400"></i><span>Căn cước công dân / Thẻ căn cước (ID Card)</span></span>
                                    <i class="fa-solid fa-chevron-down text-[10px] text-sky-300 shrink-0"></i>
                                </button>
                                <button type="button" id="tfKycCreateBtn" class="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs shrink-0 shadow">Tạo link KYC</button>
                            </div>
                        </div>
                        <div class="rounded-xl border border-slate-600/60 bg-[#1a2232]/85 p-3.5 space-y-2.5">
                            <div class="grid grid-cols-2 gap-y-1.5 text-xs">
                                <span class="text-slate-300">Đối tác kiểm duyệt (Vendor):</span><span id="tfKycVendor" class="font-bold text-sky-300">—</span>
                                <span class="text-slate-300">Mã đơn (Order ID):</span><span id="tfKycOrderId" class="font-mono font-bold text-slate-200">—</span>
                            </div>
                            <div class="space-y-1 pt-1">
                                <div class="text-[11px] font-extrabold text-amber-300 uppercase">LINK XÁC MINH (VERIFY URL):</div>
                                <textarea id="tfKycUrlBox" readonly rows="4" placeholder="Link KYC sau khi tạo sẽ hiển thị ở đây..." class="w-full rounded-xl bg-[#111926] border border-slate-700 p-2.5 font-mono text-[11px] text-sky-300 placeholder-sky-400/50 outline-none"></textarea>
                            </div>
                            <div class="flex justify-end">
                                <button type="button" id="tfKycOpenBrowserBtn" class="px-4 py-2 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-emerald-100 font-extrabold text-xs">Mở Trình Duyệt</button>
                            </div>
                        </div>
                        <div id="tfKycStatusBar" class="rounded-xl border border-slate-700/80 bg-[#161c28] px-3 py-2 text-center text-xs text-slate-300 font-semibold">Sẵn sàng tạo link xác minh.</div>
                    </div>
                `);
                const kycDocs = [
                    { val: 'ID_CARD', icon: 'fa-regular fa-id-card text-sky-400', lbl: 'Căn cước công dân / Thẻ căn cước (ID Card)' },
                    { val: 'PASSPORT', icon: 'fa-solid fa-passport text-amber-300', lbl: 'Hộ chiếu (Passport)' },
                    { val: 'DRIVERS_LICENSE', icon: 'fa-solid fa-car text-emerald-300', lbl: "Bằng lái xe (Driver's License)" },
                ];
                byId('tfKycDocBtn')?.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const btn = e.currentTarget;
                    const cur = byId('tfKycDocType')?.value || 'ID_CARD';
                    const html = kycDocs.map((d) => `<button type="button" data-tf-kyc-pk="${d.val}" class="tf-util-item ${cur === d.val ? 'active' : ''}"><i class="${d.icon} w-4 text-center"></i><span>${esc(d.lbl)}</span></button>`).join('');
                    openCustomDropdown(btn, html, { align: 'center', minWidth: Math.round(btn.getBoundingClientRect().width), key: 'kyc:doctype' });
                    byId('tfCustomDropdownMenu')?.querySelectorAll('[data-tf-kyc-pk]').forEach((opt) => {
                        opt.onclick = (ev) => {
                            ev.stopPropagation();
                            const d = kycDocs.find((x) => x.val === opt.getAttribute('data-tf-kyc-pk'));
                            if (d) {
                                if (byId('tfKycDocType')) byId('tfKycDocType').value = d.val;
                                if (byId('tfKycDocDisp')) byId('tfKycDocDisp').innerHTML = `<i class="${d.icon}"></i><span>${esc(d.lbl)}</span>`;
                            }
                            closeFloatingMenus();
                        };
                    });
                });
                byId('tfKycCreateBtn')?.addEventListener('click', async () => {
                    try {
                        const kr = await withOverlay('Đang tạo Link KYC...', r.channel, () => apiCmd('utility_action', { kind: 'kyc_link', channel_id: cid, create: true, document_type: byId('tfKycDocType').value }, 35));
                        const d = kr.data || {};
                        const inner = d.data || d;
                        const link = inner.url || inner.verify_url || inner.kyc_url || d.url || '';
                        if (byId('tfKycVendor')) byId('tfKycVendor').textContent = inner.vendor || d.vendor || '—';
                        if (byId('tfKycOrderId')) byId('tfKycOrderId').textContent = inner.order_id || inner.verify_id || d.order_id || '—';
                        if (byId('tfKycUrlBox')) byId('tfKycUrlBox').value = link;
                        if (byId('tfKycStatusBar')) {
                            byId('tfKycStatusBar').className = 'rounded-xl border px-3 py-2 text-center text-xs font-bold ' + (link ? 'border-emerald-500/50 bg-emerald-950/40 text-emerald-300' : 'border-amber-500/50 bg-amber-950/40 text-amber-300');
                            byId('tfKycStatusBar').textContent = link ? '✅ Đã tạo Link KYC thành công!' : (d.error || d.message || 'TikTok chưa trả về link KYC cho tài khoản này.');
                        }
                    } catch (e) { if (byId('tfKycStatusBar')) byId('tfKycStatusBar').textContent = '❌ ' + e.message; }
                });
                byId('tfKycOpenBrowserBtn')?.addEventListener('click', () => {
                    const link = byId('tfKycUrlBox')?.value.trim();
                    if (!link) return toast('Chưa có link KYC để mở.', 'warn');
                    window.open(link, '_blank', 'noopener');
                });
                return;
            }

            if (kind === 'apply_crp') {
                showDesktopModal('max-w-[460px]', `
                    <div class="rounded-2xl border border-indigo-400/50 p-6 space-y-5 text-xs text-slate-200 shadow-2xl" style="background:linear-gradient(155deg,#251461 0%,#19255a 55%,#14385c 100%);">
                        <div class="flex items-start gap-4">
                            <div class="w-11 h-11 rounded-full bg-sky-500 text-white flex items-center justify-center text-xl font-black shrink-0 shadow">?</div>
                            <div class="text-sm font-bold text-white leading-relaxed pt-0.5">
                                Bạn có chắc muốn gửi đơn đăng ký Creator Rewards Program cho kênh <span class="text-amber-300 font-extrabold">${esc(lbl)}</span>?
                            </div>
                        </div>
                        <div id="tfCrpApplyMsg" class="text-xs font-bold text-center"></div>
                        <div class="flex justify-end gap-3">
                            <button type="button" id="tfCrpApplyYes" class="px-9 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-sm shadow">Yes</button>
                            <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-9 py-2.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-extrabold text-sm shadow">No</button>
                        </div>
                    </div>
                `);
                byId('tfCrpApplyYes')?.addEventListener('click', async () => {
                    try {
                        const sr = await withOverlay('Đang gửi duyệt BKT (Apply CRP)...', lbl, () => apiCmd('utility_action', { kind: 'apply_crp', channel_id: cid, submit: true }, 35));
                        const sd = sr.data || {};
                        byId('tfCrpApplyMsg').innerHTML = sd.success
                            ? '<span class="text-emerald-300">✅ Đã gửi duyệt BKT thành công!</span>'
                            : `<span class="text-amber-300">${esc(sd.error || sd.message || 'TikTok chưa chấp nhận yêu cầu duyệt BKT.')}</span>`;
                    } catch (e) { byId('tfCrpApplyMsg').innerHTML = `<span class="text-rose-400">❌ ${esc(e.message)}</span>`; }
                });
                return;
            }

            if (kind === 'opt_out_crp') {
                showDesktopModal('max-w-[480px]', `
                    <div class="rounded-2xl border border-indigo-400/50 p-6 space-y-5 text-xs text-slate-200 shadow-2xl" style="background:linear-gradient(155deg,#251461 0%,#19255a 55%,#14385c 100%);">
                        <div class="flex items-start gap-4">
                            <div class="text-4xl leading-none shrink-0">⚠️</div>
                            <div class="space-y-2.5 text-sm">
                                <div class="font-black text-rose-500 uppercase tracking-wide">CẢNH BÁO QUAN TRỌNG:</div>
                                <div class="font-bold text-white">Bạn có chắc muốn RỜI KHỎI quỹ BKT của kênh <span class="text-amber-300">${esc(lbl)}</span>?</div>
                                <div class="font-bold text-slate-100">Toàn bộ video sẽ ngừng tạo doanh thu!</div>
                            </div>
                        </div>
                        <div id="tfOptOutMsg" class="text-xs font-bold text-center"></div>
                        <div class="flex justify-end gap-3">
                            <button type="button" id="tfOptOutConfirm" class="px-9 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 border border-sky-400/60 text-white font-extrabold text-sm shadow">Yes</button>
                            <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-9 py-2.5 rounded-xl bg-slate-700/80 hover:bg-slate-600 border border-sky-400/50 text-white font-extrabold text-sm shadow">No</button>
                        </div>
                    </div>
                `);
                byId('tfOptOutConfirm')?.addEventListener('click', async () => {
                    try {
                        const rr = await withOverlay('Đang gửi yêu cầu thoát quỹ BKT...', lbl, () => apiCmd('utility_action', { kind: 'opt_out_crp', channel_id: cid, confirm: true }, 30));
                        const d = rr.data || {};
                        byId('tfOptOutMsg').innerHTML = d.success
                            ? '<span class="text-emerald-300">✅ Đã thoát quỹ thành công!</span>'
                            : `<span class="text-rose-400">❌ ${esc(d.error || d.message || 'Không thể thoát quỹ')}</span>`;
                    } catch (e) { byId('tfOptOutMsg').innerHTML = `<span class="text-rose-400">❌ ${esc(e.message)}</span>`; }
                });
                return;
            }

            // VPCS 2 (1:1 Desktop App — Screenshot 5)
            return await renderVpcs2Modal(cid);
        } catch (e) { toast(e.message, 'error'); }
    }

    function vpcsReasons(item) {
        const reasons = Array.isArray(item.ineligible_reasons) ? item.ineligible_reasons : [item.ineligible_reasons];
        const text = (...fields) => fields.find((field) => typeof field === 'string' && field.trim())?.trim() || '';
        const seen = new Set();
        return reasons.flatMap((reason) => {
            const detail = reason && typeof reason === 'object' ? text(reason.description, reason.content, reason.message, reason.detail) : '';
            const rawTitle = typeof reason === 'string' ? text(reason) : text(reason?.title, reason?.name, reason?.label, reason?.reason);
            let title = rawTitle || detail;
            if (/^(fyp|for_you|not_eligible_for_feed|recommendation_restricted)$/i.test(title)) title = 'Hạn chế đề xuất trên bảng tin Cho bạn';
            if (/^(unoriginal|duplicate|low_quality)$/i.test(title)) title = 'Nội dung không nguyên bản hoặc chất lượng thấp';
            if (/^(duration|short|video_too_short)$/i.test(title)) title = 'Video chưa đủ thời lượng nhận thưởng';
            if (!title || seen.has(title)) return [];
            seen.add(title);
            return [{ title, detail: detail !== title ? detail : '' }];
        });
    }

    function vpcsCrpStatus(response) {
        const data = response?.data?.data || response?.data;
        const profile = data?.profile;
        if (data?.status_code != null && Number(data.status_code) !== 0) return 'unknown';
        const status = Number(profile?.profile_status);
        if (status === 3) return 'joined';
        if ([4, 8].includes(status)) return 'reviewing';
        if (Number.isInteger(status) && status > 0) return 'not-joined';
        return 'unknown';
    }

    function loadVpcsCovers(dialog, channelId, agentId, needsStudioList, checkPostRows) {
        const images = [...dialog.querySelectorAll('img[data-tf-cp-cover]')];
        if (!images.length) return;
        const covers = {
            agentId, requests: new Map(), pending: new Map(),
            isCurrent: () => dialog.isConnected && !byId('tfModalCheckResult').classList.contains('hidden'),
        };
        const missingStudioRows = images.some(image => {
            const id = image.dataset.tfCpCover;
            return id && !checkPostRows.has(id) && !displayedPostCovers.has(postCoverCacheKey(agentId, channelId, id));
        });
        if (needsStudioList && missingStudioRows) {
            covers.seedReady = apiCmd('direct_check', {
                mode: 'post', channel_ids: [channelId], count: 20,
                post_list_only: true, post_cover_seed: true,
            }, 18, agentId, AbortSignal.timeout(20000)).then(source => {
                const coverUrls = new Map((source.items || []).map(item => [String(item.aweme_id), item.cover_url]));
                for (const image of images) {
                    const url = coverUrls.get(image.dataset.tfCpCover);
                    if (url) image.dataset.tfCpFallback = `/api/proxy/image?strict=true&url=${encodeURIComponent(url)}`;
                }
            }).catch(() => {});
        }
        void loadPostCoversInOrder(dialog, channelId, covers);
    }

    async function renderVpcs2Modal(cid) {
        const lbl = channelLabelById(cid);
        const agentId = latestState?.agent_id || latestState?.snapshot?.machine?.agent_id;
        const [r, crp] = await withOverlay('Đang kiểm tra VPCS 2 · Điều kiện thưởng...', lbl, () => Promise.all([
            apiCmd('utility_action', { kind: 'vpcs2', channel_id: cid }, 45, agentId),
            apiCmd('utility_action', { kind: 'apply_crp', channel_id: cid, submit: false }, 25, agentId).catch(() => null),
        ]));
        const d = r.data || {};
        const list = [d.video_list, d.items, d.records, d.videos].find(Array.isArray)?.slice(0, 20) || [];
        const uname = String(r.channel || lbl).startsWith('@') ? (r.channel || lbl) : `@${r.channel || lbl}`;
        const reg = String(r.region || 'US').toUpperCase();
        const crpStatus = vpcsCrpStatus(crp);
        const crpLabel = { joined: 'Đã tham gia CRP', reviewing: 'Đang xét duyệt CRP',
            'not-joined': 'Chưa tham gia CRP', unknown: 'Chưa xác minh CRP' }[crpStatus];
        const isDurationOnlyReason = (title) => /dưới 1 phút|chưa đủ thời lượng|under 1 minute|video_too_short|duration/i.test(String(title || ''));
        const isEligible = (it) => it.eligibility !== false && !it.has_penalty && !it.is_fyp_restricted && !vpcsReasons(it).length;
        const hasViolation = (it) => {
            if (it.has_penalty || it.is_fyp_restricted || it.is_fq_penalty || it.shadowban) return true;
            const reasons = vpcsReasons(it);
            return reasons.some(({ title }) => !isDurationOnlyReason(title));
        };
        const vpcsCount = list.filter((it) => !isEligible(it) && hasViolation(it)).length;
        const checkPostRows = cpState.channelId === cid && (cpState.coverLoads?.agentId || '') === (agentId || '')
            ? new Map(cpState.items.map(item => [String(item.aweme_id), item])) : new Map();

        const fmtDur = (sec) => {
            const s = Math.max(0, Math.round(Number(sec || 0)));
            const m = Math.floor(s / 60);
            return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
        };
        const fmtVpcsDate = (raw) => {
            if (!raw) return '—';
            const n = Number(raw);
            if (!Number.isNaN(n) && n > 100000) {
                const dt = new Date(n > 1e12 ? n : n * 1000);
                const pad = (x) => String(x).padStart(2, '0');
                return `${pad(dt.getDate())}/${pad(dt.getMonth() + 1)}/${dt.getFullYear()} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
            }
            return String(raw);
        };
        const reasonTextFor = (it) => {
            if (isEligible(it)) return 'Video đạt chuẩn quỹ thưởng.';
            return vpcsReasons(it).map(({ title, detail }) => detail ? `${title}: ${detail}` : title).join(' · ')
                || 'TikTok chưa trả chi tiết lý do.';
        };

        const rowsHtml = list.length ? list.map((it, i) => {
            const vid = String(it.vid || it.aweme_id || it.id || it.video_id || '');
            const eligible = isEligible(it);
            const violated = !eligible && hasViolation(it);
            const shortOnly = !eligible && !violated;
            const apSt = Number(it.appeal_status ?? 0);
            const cpItem = checkPostRows.get(vid);
            const coverUrl = cpItem?.cover_url || it.cover_url;
            const cover = coverUrl ? `/api/proxy/image?strict=true&url=${encodeURIComponent(coverUrl)}` : '';
            const validId = /^\d{15,24}$/.test(vid);
            const visibility = Number(cpItem?.visibility || it.visibility);
            const [visibilityLabel, visibilityClass] = {
                1: ['Công khai', 'bg-emerald-950/90 border-emerald-500/60 text-emerald-300'],
                2: ['Riêng tư', 'bg-rose-950/90 border-rose-500/60 text-rose-300'],
                3: ['Bạn bè', 'bg-amber-950/90 border-amber-500/60 text-amber-300'],
            }[visibility] || ['Chưa rõ', 'bg-slate-800 border-slate-600 text-slate-300'];
            const openUrl = it.share_url || `https://www.tiktok.com/${uname}/video/${vid}`;
            const durStr = it.durationSec ? fmtDur(it.durationSec) : (it.duration_str || '');
            const errHtml = eligible
                ? `<span class="font-extrabold text-emerald-400">Đủ điều kiện</span>`
                : (shortOnly
                    ? `<span class="font-bold text-slate-300 inline-flex items-center gap-1"><span>⏱</span><span>Không đủ điều kiện</span></span>`
                    : `<span class="font-extrabold text-rose-400 inline-flex items-center gap-1"><span>🚨</span><span>${it.is_fyp_restricted || it.is_fq_penalty || it.shadowban ? 'Mất FYP' : 'Không đủ điều kiện'}</span></span>`);
            const detailTxt = reasonTextFor(it);
            const detailSummary = vpcsReasons(it).map(({ title }) => title).join(' · ') || detailTxt;
            let topStBadge = `<span class="px-2.5 py-0.5 rounded-md bg-sky-600 text-white font-extrabold text-[10.5px]">Đủ điều kiện</span>`;
            if (shortOnly) {
                topStBadge = `<span class="px-2.5 py-0.5 rounded-md bg-slate-800 border border-slate-600 text-slate-300 font-bold text-[10.5px]">Không đủ ĐK</span>`;
            } else if (violated) {
                if (apSt === 2 || apSt === 3) {
                    topStBadge = `<span class="px-2.5 py-0.5 rounded-md bg-amber-950/80 border border-amber-400/70 text-amber-300 font-extrabold text-[10.5px]">Đang kháng</span>`;
                } else if (apSt === 1) {
                    topStBadge = `<span class="px-2.5 py-0.5 rounded-md bg-emerald-950 border border-emerald-400/70 text-emerald-300 font-extrabold text-[10.5px]">Đã kháng</span>`;
                } else if (apSt === 4) {
                    topStBadge = `<span class="px-2.5 py-0.5 rounded-md bg-rose-950 border border-rose-500/70 text-rose-300 font-extrabold text-[10.5px]">Kháng xịt</span>`;
                } else {
                    topStBadge = `<span class="px-2.5 py-0.5 rounded-md bg-rose-950 border border-rose-500/70 text-rose-300 font-extrabold text-[10.5px]">Vi phạm</span>`;
                }
            }
            const appealBtn = !violated
                ? `<button type="button" disabled class="min-w-[82px] px-2.5 py-1 rounded-lg bg-slate-800/70 border border-slate-700 text-slate-500 font-bold text-[10.5px] whitespace-nowrap cursor-not-allowed">Kháng</button>`
                : ((apSt === 2 || apSt === 3)
                    ? `<button type="button" disabled class="min-w-[82px] px-2.5 py-1 rounded-lg bg-slate-800/80 border border-slate-600 text-slate-400 font-bold text-[10.5px] whitespace-nowrap cursor-not-allowed">Đang kháng</button>`
                    : (apSt === 1
                        ? `<button type="button" disabled class="min-w-[82px] px-2.5 py-1 rounded-lg bg-emerald-950/70 border border-emerald-700 text-emerald-400 font-bold text-[10.5px] whitespace-nowrap cursor-not-allowed">Đã kháng</button>`
                        : `<button type="button" data-tf-vpcs-appeal="${esc(vid)}" class="min-w-[82px] px-2.5 py-1 rounded-lg bg-[#dc2646] hover:bg-[#e11d48] border border-rose-400/60 text-white font-extrabold text-[10.5px] whitespace-nowrap shadow">Kháng</button>`));
            const detailBtn = !violated
                ? `<button type="button" disabled class="min-w-[82px] px-2.5 py-1 rounded-lg bg-slate-800/70 border border-slate-700 text-slate-500 font-bold text-[10.5px] whitespace-nowrap cursor-not-allowed">Chi tiết</button>`
                : `<button type="button" data-tf-vpcs-detail="${esc(vid)}" class="min-w-[82px] px-2.5 py-1 rounded-lg bg-[#0d9488] hover:bg-[#0f766e] border border-teal-300/60 text-white font-extrabold text-[10.5px] whitespace-nowrap shadow">Chi tiết</button>`;

            return `
                <tr class="tf-vpcs-row hover:bg-slate-800/50 transition">
                    <td class="py-2.5 px-2 text-center font-extrabold text-white border-r border-slate-700/70">${i + 1}</td>
                    <td class="py-2 px-2 text-center border-r border-slate-700/70">
                        <a href="${esc(openUrl)}" target="_blank" rel="noopener" title="${validId || cover ? 'Đang tải ảnh bìa' : 'Chưa có ảnh bìa'}" class="tf-vpcs-cover relative inline-block rounded-md overflow-hidden bg-slate-950 border border-slate-700 shadow">
                            <span class="absolute inset-0 flex items-center justify-center pb-2 text-slate-500" aria-hidden="true"><i class="fa-solid fa-image text-xs"></i></span>
                            <img data-tf-cp-cover="${esc(vid)}" data-tf-cp-primary="${visibility === 1 ? 'proxy' : 'agent'}" data-tf-cp-fallback="${esc(cover)}" style="visibility:hidden" class="relative block w-full h-full object-cover" referrerpolicy="no-referrer" alt="" />
                            ${durStr ? `<span class="absolute bottom-0.5 inset-x-0.5 rounded bg-black/80 text-[9px] font-mono font-bold text-white text-center whitespace-nowrap">${esc(durStr)}</span>` : ''}
                        </a>
                    </td>
                    <td class="py-2.5 px-3 border-r border-slate-700/70 max-w-[340px]">
                        <div class="font-bold text-slate-100 leading-snug break-words line-clamp-2">${esc(it.description || it.desc || it.title || '—')}</div>
                        <div class="text-[11px] text-sky-400 font-mono font-semibold mt-1"><i class="fa-regular fa-clock mr-1"></i>${esc(fmtVpcsDate(it.video_posted_date || it.create_time))}</div>
                    </td>
                    <td class="py-2.5 px-2.5 text-center border-r border-slate-700/70 whitespace-nowrap">${errHtml}</td>
                    <td class="px-3 text-center text-slate-200 border-r border-slate-700/70 leading-tight"><div class="line-clamp-2 break-words" title="${esc(detailTxt)}">${esc(detailSummary)}</div></td>
                    <td class="py-2.5 px-2.5 text-center border-r border-slate-700/70">
                        <button type="button" data-tf-vpcs-copy="${esc(vid)}" title="Click để sao chép" class="px-2.5 py-1 rounded-lg bg-[#192130] hover:bg-cyan-950 border border-slate-700 hover:border-cyan-400/60 font-mono text-[11px] text-slate-200">${esc(vid)}</button>
                    </td>
                    <td class="py-2 px-2 text-center border-r border-slate-700/70">
                        <div class="flex flex-col items-center gap-1">
                            ${topStBadge}
                            <span class="px-2.5 py-0.5 rounded-md border ${visibilityClass} font-bold text-[10.5px]">${visibilityLabel}</span>
                        </div>
                    </td>
                    <td class="py-2 px-2 text-center">
                        <div class="flex flex-col items-center gap-1">
                            ${appealBtn}
                            ${detailBtn}
                        </div>
                    </td>
                </tr>
            `;
        }).join('') : `<tr><td colspan="8" class="py-12 text-center text-slate-400">${esc(d.error || d.message || 'Không có video nào trong danh sách VPCS 2.')}</td></tr>`;

        showDesktopModal('max-w-[1120px]', `
            <div id="tfVpcsDialog" class="flex flex-col rounded-2xl border border-slate-700/80 overflow-hidden bg-[#12161f] text-xs text-slate-200 shadow-2xl">
                <!-- Header (1:1 Screenshot 5) -->
                <div class="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-2.5">
                    <div class="flex flex-wrap items-center gap-2.5">
                        <div class="w-9 h-9 rounded-xl bg-[#1a2234] border border-slate-700 flex items-center justify-center text-sky-400 text-lg"><i class="fa-solid fa-shield-halved"></i></div>
                        <span class="text-lg font-black text-white tracking-tight">VPCS 2 · Điều kiện thưởng</span>
                        <span class="text-sm font-extrabold text-amber-400">${esc(uname)}</span>
                        <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-blue-600 text-white font-extrabold text-[11px]">${regionFlagImg(reg, 'w-4 h-3', '')}<span>${esc(reg)}</span></span>
                        <span class="px-2.5 py-1 rounded-lg border ${crpStatus === 'joined' ? 'bg-emerald-950/80 border-emerald-500/60 text-emerald-300' : 'bg-slate-800/80 border-slate-600 text-slate-300'} text-[11px] font-bold">${crpLabel}</span>
                    </div>
                    <div class="flex items-center gap-2">
                        <a href="https://www.tiktok.com/${esc(uname)}" target="_blank" rel="noopener" class="px-3.5 py-2 rounded-xl bg-[#0284c7] hover:bg-[#0369a1] border border-sky-300/50 text-white font-extrabold text-xs inline-flex items-center gap-1.5 shadow"><i class="fa-solid fa-globe"></i><span>Mở kênh</span></a>
                        <button type="button" id="tfVpcsRescanBtn" class="px-3.5 py-2 rounded-xl bg-[#dc2646] hover:bg-[#e11d48] border border-rose-300/50 text-white font-extrabold text-xs inline-flex items-center gap-1.5 shadow"><i class="fa-solid fa-circle-check"></i><span>Kiểm tra</span></button>
                        <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-8 h-8 rounded-xl bg-slate-800 hover:bg-rose-600 text-white font-bold">×</button>
                    </div>
                </div>

                <!-- 8-Column Bordered Table -->
                <div id="tfVpcsTableScroll" class="bg-[#171d29] custom-scrollbar">
                        <table class="w-full min-w-[1040px] table-fixed border-collapse text-xs">
                            <thead class="sticky top-0 z-10 bg-[#1a2232] text-slate-100 font-extrabold text-[12px] border-b-2 border-sky-400/70">
                                <tr>
                                    <th class="py-2.5 px-2 text-center border-r border-slate-700/70 w-12">STT</th>
                                    <th class="py-2.5 px-2 text-center border-r border-slate-700/70 w-20">Ảnh bìa</th>
                                    <th class="py-2.5 px-3 text-center border-r border-slate-700/70">Mô tả</th>
                                    <th class="py-2.5 px-2.5 text-center border-r border-slate-700/70">Lỗi</th>
                                    <th class="py-2.5 px-3 text-center border-r border-slate-700/70 w-52">Chi tiết</th>
                                    <th class="py-2.5 px-2.5 text-center border-r border-slate-700/70 w-40">aweme_id</th>
                                    <th class="py-2.5 px-2 text-center border-r border-slate-700/70 w-28">Trạng thái</th>
                                    <th class="py-2.5 px-2 text-center w-24">Thao tác</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-700/70">${rowsHtml}</tbody>
                        </table>
                </div>

                <!-- Footer -->
                <div class="flex shrink-0 items-center justify-between px-4 py-2 border-t border-slate-700/80">
                    <div class="text-sm font-extrabold text-white">${vpcsCount} video dính VPCS</div>
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-5 py-2 rounded-xl bg-[#dc2646] hover:bg-[#e11d48] border border-rose-400/60 text-white font-extrabold text-xs shadow">Đóng</button>
                </div>
            </div>
        `);
        fitCheckPostRows();

        const needsStudioList = !r.post_cover_cache_ready || list.some(item => !item.cover_url);
        loadVpcsCovers(byId('tfVpcsDialog'), cid, agentId, needsStudioList, checkPostRows);

        byId('tfVpcsRescanBtn')?.addEventListener('click', () => renderVpcs2Modal(cid).catch((e) => toast(e.message, 'error')));
        document.querySelectorAll('[data-tf-vpcs-copy]').forEach((b) => {
            b.onclick = () => {
                const id = b.getAttribute('data-tf-vpcs-copy');
                navigator.clipboard?.writeText(id).catch(() => {});
                toast(`Đã sao chép aweme_id: ${id}`, 'success');
            };
        });
        document.querySelectorAll('[data-tf-vpcs-detail]').forEach((b) => {
            b.onclick = () => {
                const vid = b.getAttribute('data-tf-vpcs-detail');
                const it = list.find((x) => String(x.vid || x.aweme_id || x.id) === vid);
                if (!it) return;
                openPenaltyRecordModal(cid, {
                    aweme_id: vid,
                    desc: it.description || it.desc || '',
                    issuer: it.issuer || 'FQ',
                    penalty_id: it.penalty_id ?? '0',
                    appeal_status: it.appeal_status ?? 0,
                    penalty_details: reasonTextFor(it),
                    share_url: it.share_url || '',
                });
            };
        });
        document.querySelectorAll('[data-tf-vpcs-appeal]').forEach((b) => {
            b.onclick = async () => {
                const vid = b.getAttribute('data-tf-vpcs-appeal');
                const it = list.find((x) => String(x.vid || x.aweme_id || x.id) === vid);
                if (!it) return;
                try {
                    const res = await withOverlay('Đang gửi đơn kháng VPCS 2...', vid, () => apiCmd('post_appeal_video', {
                        channel_id: cid,
                        aweme_id: vid,
                        penalty_id: String(it.penalty_id ?? '0'),
                        reason_text: 'This video is original edited content and follows TikTok Community Guidelines. Please review again.',
                    }, 35));
                    if (res?.success) {
                        toast(`✅ Đã gửi kháng nghị video ${vid}!`, 'success');
                        renderVpcs2Modal(cid);
                    } else {
                        toast(res?.error || res?.message || 'TikTok chưa chấp nhận kháng nghị.', 'warn');
                    }
                } catch (e) { toast(e.message, 'error'); }
            };
        });
    }

    // "⚙️ Tiện ích ▼" dropdown menu (attached to document.body — exact flush position & tight auto width!)
    const utilMenu = byId('tfUtilitiesMenu');
    function toggleUtilMenu(btn) {
        if (!utilMenu || !btn) return;
        const wasHidden = utilMenu.classList.contains('hidden');
        closeFloatingMenus();
        if (!wasHidden) return;
        utilMenu.style.visibility = 'hidden';
        utilMenu.classList.remove('hidden');
        const rect = btn.getBoundingClientRect();
        const mw = utilMenu.offsetWidth;
        const mh = utilMenu.offsetHeight;
        let left = rect.left + rect.width / 2 - mw / 2;
        left = Math.max(8, Math.min(window.innerWidth - mw - 8, left));
        let top = rect.bottom + 4;
        if (top + mh > window.innerHeight - 8 && rect.top - mh - 4 >= 8) {
            top = rect.top - mh - 4;
        }
        utilMenu.style.left = `${Math.round(left)}px`;
        utilMenu.style.top = `${Math.round(top)}px`;
        utilMenu.style.visibility = 'visible';
    }
    byId('tfBtnUtilitiesDash')?.addEventListener('click', (e) => { e.stopPropagation(); toggleUtilMenu(e.currentTarget); });
    byId('tfBtnUtilitiesStats')?.addEventListener('click', (e) => { e.stopPropagation(); toggleUtilMenu(e.currentTarget); });
    document.addEventListener('click', closeFloatingMenus);

    utilMenu?.querySelectorAll('[data-tf-util]').forEach((b) => {
        b.onclick = () => {
            utilMenu.classList.add('hidden');
            handleUtilityClick(b.getAttribute('data-tf-util'), b.textContent.trim());
        };
    });
    utilMenu?.querySelectorAll('[data-tf-check-util]').forEach((b) => {
        const mode = b.getAttribute('data-tf-check-util');
        setToolbarTooltip(b, mode === 'kyc'
            ? ['🛡️ Check KYC & PTTT', '#38bdf8', ['Xác minh', 'Kiểm tra danh tính và thông tin thanh toán']]
            : ['🛂 Check TT Passport', '#38bdf8', ['Hồ sơ', 'Đọc thông tin tài khoản và quốc gia đăng ký']]);
        b.onclick = async () => {
            utilMenu.classList.add('hidden');
            const ids = targetChannelIdsForAction();
            if (!ids.length) return toast('Vui lòng click chọn ít nhất 1 tài khoản trong bảng trước!', 'warn');
            await runToolbarCheck(mode, ids);
        };
    });
    utilMenu?.querySelectorAll('[data-tf-util-nav]').forEach((b) => {
        b.onclick = () => { utilMenu.classList.add('hidden'); switchLeftNav(b.getAttribute('data-tf-util-nav')); };
    });

    // Account modal tabs, title-mode cards, single & bulk submit
    byId('tfAccTabSingle')?.addEventListener('click', () => switchAccountModalTab('single'));
    byId('tfAccTabBulk')?.addEventListener('click', () => switchAccountModalTab('bulk'));
    byId('tfAccEditPass')?.addEventListener('click', (event) => {
        const passwordInput = byId('tfAccPass');
        event.currentTarget.classList.add('hidden');
        passwordInput.disabled = false;
        passwordInput.classList.remove('hidden');
        passwordInput.focus();
    });
    byId('tfAccountForm')?.querySelectorAll('.tf-tmode-card').forEach((card) => {
        card.onclick = () => syncTitleModeCards(card.getAttribute('data-tf-tmode'));
    });
    byId('tfBulkTextarea')?.addEventListener('input', (e) => {
        const lines = (e.target.value || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#') && s.includes('|'));
        if (byId('tfBulkValidCount')) byId('tfBulkValidCount').textContent = `${lines.length} tài khoản hợp lệ`;
    });
    byId('tfAccountForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = byId('tfAccEmail')?.value.trim() || '';
        const uname = byId('tfAccUser')?.value.trim() || '';
        const id = byId('tfAccId').value.trim();
        const groupId = byId('tfAccGroup').value;
        const scope = groupStateScope(latestState);
        if (!email && !uname) return toast('Vui lòng nhập Email TikTok hoặc Username.', 'warn');
        try {
            await withOverlay('Đang lưu tài khoản...', uname || email, () => apiCmd('save_channel', {
                id,
                username: uname,
                display_name: byId('tfAccDisplay')?.value.trim() || '',
                email,
                tiktok_password: byId('tfAccPass')?.value.trim() || '',
                outlook_oauth: byId('tfAccOAuth')?.value.trim() || '',
                group_id: groupId,
                folder: byId('tfAccFolder').value.trim(),
                title_mode: byId('tfAccTitleMode').value,
                daily_upload_limit: Number(byId('tfAccLimit')?.value || 3),
                pia_region: byId('tfAccRegion').value,
                proxy_id: byId('tfAccProxySelect')?.value || '',
            }));
            if (!id && groupId && scope === groupStateScope(latestState)) selectUploaderGroup(groupId);
            byId('tfModalAccount').classList.add('hidden');
            toast('Đã lưu tài khoản!', 'success');
            refreshState(false);
        } catch (err) { toast(err.message, 'error'); }
    });
    byId('tfBulkImportForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const txt = byId('tfBulkTextarea')?.value.trim() || '';
        const groupId = byId('tfBulkGroup')?.value || '';
        const scope = groupStateScope(latestState);
        if (!txt) return toast('Hãy dán danh sách tài khoản trước.', 'warn');
        try {
            const r = await withOverlay('Đang thêm tài khoản hàng loạt...', '', () => apiCmd('bulk_import_accounts', {
                text: txt,
                group_id: groupId,
                pia_region: byId('tfBulkRegion')?.value || 'none',
                proxy_id: byId('tfBulkProxy')?.value || '',
            }, 30));
            if (r.added > 0 && groupId && scope === groupStateScope(latestState)) selectUploaderGroup(groupId);
            byId('tfBulkTextarea').value = '';
            if (byId('tfBulkValidCount')) byId('tfBulkValidCount').textContent = '0 tài khoản hợp lệ';
            byId('tfModalAccount').classList.add('hidden');
            toast(`Đã thêm ${r.added} tài khoản vào bảng!`, 'success');
            refreshState(false);
        } catch (err) { toast(err.message, 'error'); }
    });
    byId('tfAccPickNative')?.addEventListener('click', async () => {
        try { const r = await apiCmd('pick_folder', { initial_dir: byId('tfAccFolder').value }, 120); if (r?.path) byId('tfAccFolder').value = r.path; }
        catch (e) { toast(e.message, 'error'); }
    });
    byId('tfAccPickWeb')?.addEventListener('click', () => openDirBrowser(byId('tfAccFolder').value, false, (p) => { byId('tfAccFolder').value = p; }));

    // Quản lý nhóm kênh (1:1 Screenshot 7) button wiring
    byId('tfGrpAddBtn')?.addEventListener('click', () => openGroupFormModal(null));
    byId('tfGrpEditBtn')?.addEventListener('click', () => {
        const g = grpModalDraft.find((x) => x.id === grpModalSelectedId);
        if (!g) return toast('Chọn 1 nhóm để sửa.', 'warn');
        openGroupFormModal(g);
    });
    byId('tfGrpDelBtn')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        if (button.disabled) return;
        const g = grpModalDraft.find((x) => x.id === grpModalSelectedId);
        if (!g) return toast('Chọn 1 nhóm để xóa.', 'warn');
        const scope = groupStateScope(latestState);
        const agentId = latestState?.agent_id || latestState?.snapshot?.machine?.agent_id;
        const channelIds = (latestState?.snapshot?.channels || []).filter((c) => c.group_id === g.id).map((c) => c.id);
        if (!confirm(`Xóa nhóm "${g.name}" và ${channelIds.length} kênh khỏi TikFlow Uploader?`)) return;
        button.disabled = true;
        try {
            const result = await withOverlay('Đang xóa nhóm...', g.name, () => apiCmd('delete_group_with_channels', { group_id: g.id, channel_ids: channelIds }, undefined, agentId));
            confirmGroupRemoved(scope, g.id, channelIds);
            toast(`Đã xóa nhóm "${g.name}" và ${result.deleted_channels} kênh.`, 'success');
            void refreshState(false);
        } catch (e) {
            if (/không tìm thấy nhóm cần xóa/i.test(e.message)) {
                confirmGroupRemoved(scope, g.id, []);
                toast(`Nhóm "${g.name}" đã được xóa trước đó.`, 'info');
                void refreshState(false);
            } else {
                toast(/không hỗ trợ.*delete_group_with_channels/i.test(e.message) ? 'Cần cập nhật và mở lại TikFlow Web Agent để xóa nhóm cùng các kênh.' : e.message, 'error');
            }
        } finally {
            button.disabled = false;
        }
    });
    byId('tfGrpUpBtn')?.addEventListener('click', () => {
        const idx = grpModalDraft.findIndex((x) => x.id === grpModalSelectedId);
        if (idx <= 0) return;
        const [item] = grpModalDraft.splice(idx, 1);
        grpModalDraft.splice(idx - 1, 0, item);
        renderGroupsModalTable();
    });
    byId('tfGrpDownBtn')?.addEventListener('click', () => {
        const idx = grpModalDraft.findIndex((x) => x.id === grpModalSelectedId);
        if (idx < 0 || idx >= grpModalDraft.length - 1) return;
        const [item] = grpModalDraft.splice(idx, 1);
        grpModalDraft.splice(idx + 1, 0, item);
        renderGroupsModalTable();
    });
    byId('tfGrpSaveOrderBtn')?.addEventListener('click', async () => {
        try {
            await withOverlay('Đang lưu thứ tự nhóm...', '', () => apiCmd('reorder_groups', { group_ids: grpModalDraft.map((g) => g.id) }));
            toast('Đã lưu thay đổi nhóm kênh!', 'success');
            byId('tfModalGroups').classList.add('hidden');
            await refreshState(false);
        } catch (e) { toast(e.message, 'error'); }
    });

    // Quản lý Proxy (1:1 Screenshot 11) 7-button wiring
    byId('tfPxAddOneBtn')?.addEventListener('click', () => openProxyFormModal(null));
    byId('tfPxBulkBtn')?.addEventListener('click', () => openProxyBulkModal());
    byId('tfPxEditBtn')?.addEventListener('click', () => {
        const p = (latestState?.snapshot?.proxies || []).find((x) => x.id === pxModalSelectedId);
        if (!p) return toast('Chọn 1 proxy để sửa.', 'warn');
        openProxyFormModal(p);
    });
    byId('tfPxCheckSelBtn')?.addEventListener('click', async () => {
        if (!pxModalSelectedId) return toast('Chọn 1 proxy để check.', 'warn');
        try {
            const r = await withOverlay('Đang kiểm tra Proxy đã chọn...', '', () => apiCmd('check_proxies', { proxy_ids: [pxModalSelectedId] }, 45));
            toast(`Check xong: ${r.live}/${r.checked} proxy sống.`, r.live > 0 ? 'success' : 'warn');
            await refreshState(false);
            renderProxyModalTable();
        } catch (e) { toast(e.message, 'error'); }
    });
    byId('tfPxCheckAllBtn')?.addEventListener('click', async () => {
        const allPx = latestState?.snapshot?.proxies || [];
        if (!allPx.length) return toast('Chưa có proxy nào để check.', 'warn');
        try {
            const r = await withOverlay('Đang kiểm tra tất cả Proxy...', `${allPx.length} proxy`, () => apiCmd('check_proxies', {}, 120));
            toast(`Check tất cả xong: ${r.live}/${r.checked} proxy sống.`, r.live > 0 ? 'success' : 'warn');
            await refreshState(false);
            renderProxyModalTable();
        } catch (e) { toast(e.message, 'error'); }
    });
    byId('tfPxAssignBtn')?.addEventListener('click', async () => {
        if (!pxModalSelectedId) return toast('Chọn 1 proxy để gán cho kênh.', 'warn');
        const ids = targetChannelIdsForAction();
        if (!ids.length) return toast('Hãy chọn kênh trên Dashboard trước.', 'warn');
        if (!confirm(`Gán Proxy đã chọn cho ${ids.length} kênh đang chọn/hiển thị?`)) return;
        try {
            const r = await withOverlay('Đang gán Proxy cho kênh...', `${ids.length} kênh`, () => apiCmd('assign_proxy_bulk', { proxy_id: pxModalSelectedId, channel_ids: ids }));
            toast(`Đã gán Proxy cho ${r.assigned} kênh!`, 'success');
            await refreshState(false);
            renderProxyModalTable();
        } catch (e) { toast(e.message, 'error'); }
    });
    byId('tfPxDelBtn')?.addEventListener('click', async () => {
        if (!pxModalSelectedId) return toast('Chọn 1 proxy để xóa.', 'warn');
        if (!confirm('Xóa Proxy đã chọn?')) return;
        try {
            await apiCmd('delete_proxy', { proxy_id: pxModalSelectedId });
            pxModalSelectedId = '';
            toast('Đã xóa Proxy.', 'success');
            await refreshState(false);
            renderProxyModalTable();
        } catch (e) { toast(e.message, 'error'); }
    });

    // Dir browser buttons
    byId('tfDirUp')?.addEventListener('click', () => loadDir(byId('tfDirUp').dataset.parent || ''));
    byId('tfDirGo')?.addEventListener('click', () => loadDir(byId('tfDirPath').value.trim()));
    byId('tfDirChoose')?.addEventListener('click', () => {
        if (!dirBrowserCurrentPath) return;
        byId('tfModalDir').classList.add('hidden');
        if (dirBrowserCallback) dirBrowserCallback(dirBrowserCurrentPath);
    });

    // Tab 3 YouTube buttons
    byId('tfYtStartAllBtn')?.addEventListener('click', async () => {
        try {
            let r;
            if (selectedGroupId === ungroupedFilter) {
                const channels = channelsInGroup(latestState?.snapshot).filter(ch => ch.youtube_watch_url?.trim() && ch.youtube_monitor_enabled !== false);
                const results = await Promise.allSettled(channels.map(ch => apiCmd('youtube_watch_start', { channel_id: ch.id })));
                r = {
                    count: results.filter(result => result.status === 'fulfilled' && result.value.started).length,
                    skipped: results.filter(result => result.status === 'rejected')
                        .map(result => ({ error: result.reason?.message })),
                };
            } else {
                r = await apiCmd('youtube_watch_start_all', { group_id: selectedGroupId || 'all' });
            }
            const skippedWatch = r.skipped || [];
            if (skippedWatch.length) {
                toast(`Đã bật theo dõi ${r.count} kênh, bỏ qua ${skippedWatch.length}. ${skippedWatch[0].error || ''}`, 'warn');
            } else {
                toast(`Đã bật theo dõi 3s cho ${r.count} kênh có link YouTube!`, r.count > 0 ? 'success' : 'warn');
            }
            refreshState(false);
        } catch (e) { toast(e.message, 'error'); }
    });
    byId('tfYtStopAllBtn')?.addEventListener('click', async () => {
        try {
            const r = await apiCmd('youtube_watch_stop_all');
            toast(`Đã dừng theo dõi ${r.stopped_count} kênh.`, 'warn');
            refreshState(false);
        } catch (e) { toast(e.message, 'error'); }
    });
    // ── Modal Tạo Cấu Hình Nhanh (1:1 Desktop youtubeQuickPresetDialog — Đủ 7 tab chức năng) ──
    function openQuickPresetModal(initialPresetName = '') {
        const snap = latestState?.snapshot || {};
        const presets = (snap.presets || []).filter((p) => p.name.toLowerCase() !== 'mặc định');
        const overlays = snap.overlays || [];
        const EFFECT_GROUPS = {
            'Bộ lọc CapCut': ['Hiệu ứng 4K', 'Trong pha lê', 'Đèn HD', 'Ngày thư giãn', 'Rõ ràng 2', 'Rực nét', 'Màu HSL ngẫu nhiên', 'Chỉnh màu HSL'],
            'Bộ lọc cơ bản': ['Camera di chuyển', 'Camera lên xuống', 'Camera di chuyển + Zoom', 'Nhiễu hạt nhẹ', 'Lệch màu lách', 'Làm nét sâu', 'Lớp phủ mờ góc', 'Bóng mờ'],
            'Chuyển động': ['Lúc lắc nhẹ', 'Rung lắc nhẹ', 'Xoay 3 độ', 'Nhòe chuyển động'],
            'Màu sắc': ['Cinematic', 'Cool Blue', 'Mờ màu', 'Dreamy', 'Vintage', 'Rực rỡ', 'Warm', 'Làm tối', 'Làm sáng', 'Đổi màu liên tục'],
            'Hình ảnh': ['Mờ dần hiện', 'Làm nét', 'Hiệu ứng lens', 'Vệt đen ngang', 'Pixel hóa', 'Phim cũ xước', 'Mưa rơi nhẹ'],
        };
        const EFFECT_LABELS = { 'Xoay 3 độ': 'Xoay 1 độ' };
        const ALL_EFFECTS = Object.values(EFFECT_GROUPS).flat();
        const TEMPLATE_RATES = {
            'Small Size': [30.0, 6.0],
            'Fast Encode': [30.0, 8.0],
            'Balanced': [30.0, 15.0],
            'High Quality': [60.0, 25.0],
        };
        const LACH_MODES = [
            'Không dùng', 'Nhịp Zoom', 'Nhảy Zoom', 'Nhịp Zoom + Lật',
            'Nhảy Zoom + Lật', 'Nhịp Zoom + Màu', 'Nhảy Zoom + Màu',
            'Nhịp Zoom + Lật + Màu', 'Nhảy Zoom + Lật + Màu', 'PiP Blur',
        ];
        const TEXT_LAYERS = ['Text Tiêu Đề', 'Text Part', 'Text Nguồn', 'Text Subscribe'];
        const AUDIO_MODES = ['Hạ tông', 'Tăng tông', 'Đảo kênh', 'Tiếng vang', 'Tăng Bass', 'Vòm 3D', 'Giả lập', 'Lọc nhiễu'];
        const FONTS = ['Arial', 'Arial Black', 'Tahoma', 'Verdana', 'Times New Roman', 'Segoe UI', 'Impact'];

        const qpDropdownHtml = (id, initVal, initLabel, extraBtnCls = 'w-full') => `
            <input type="hidden" id="${id}" value="${esc(initVal)}" />
            <button type="button" id="${id}Btn" class="${extraBtnCls} flex items-center justify-between gap-2 rounded-lg bg-[#0d1629] hover:bg-[#172647] border border-sky-400/50 px-3 py-1.5 text-white font-semibold text-xs transition cursor-pointer">
                <span id="${id}Lbl" class="truncate">${esc(initLabel)}</span>
                <i class="fa-solid fa-chevron-down text-[10px] text-sky-300 shrink-0"></i>
            </button>
        `;

        let loadedRaw = {};
        let textConfigs = {
            'Text Tiêu Đề': { font: 'Tahoma', size: 42, color: '#FFFFFF', box: '#000000', box_opacity: 80, has_outline: false, outline_color: '#000000', outline_size: 2, has_shadow: false, uppercase: false, border_radius: 12 },
            'Text Part': { font: 'Tahoma', size: 40, color: '#FFFF00', box: '#000000', box_opacity: 80, has_outline: false, outline_color: '#000000', outline_size: 2, has_shadow: false, uppercase: false, border_radius: 12 },
            'Text Nguồn': { font: 'Tahoma', size: 32, color: '#FFFFFF', box: '#000000', box_opacity: 60, has_outline: false, outline_color: '#000000', outline_size: 2, has_shadow: false, uppercase: false, border_radius: 10 },
            'Text Subscribe': { font: 'Tahoma', size: 34, color: '#FF3B30', box: '#FFFFFF', box_opacity: 90, has_outline: false, outline_color: '#000000', outline_size: 2, has_shadow: false, uppercase: true, border_radius: 12 },
            'Phụ Đề Tự Động': { font: 'Impact', size: 60, color: '#FFFF00', box: '#000000', box_opacity: 70, has_outline: true, outline_color: '#000000', outline_size: 2, effect: 'Pop-up (1 chữ)' },
        };
        let activeTextKey = '';
        let activeTab = 'general';

        const tabDefs = [
            { id: 'general', label: '⚙️ Cấu hình chung' },
            { id: 'effect', label: '✨ Effect' },
            { id: 'color', label: '🎨 Chỉnh màu' },
            { id: 'text', label: '🔤 Text' },
            { id: 'subtitle', label: '💬 Add phụ đề' },
            { id: 'audio', label: '🔊 Âm thanh' },
            { id: 'ai', label: '🤖 AI Auto' },
        ];

        const effectBoxesHtml = Object.entries(EFFECT_GROUPS).map(([grp, names]) => `
            <div class="rounded-xl border border-slate-700/80 bg-[#19202b] p-3 space-y-2">
                <div class="text-xs font-extrabold text-amber-300">${esc(grp)}</div>
                <div class="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1.5">
                    ${names.map((nm) => `<label class="inline-flex items-center gap-1.5 text-xs text-slate-200 cursor-pointer"><input type="checkbox" class="qp-eff accent-cyan-400" value="${esc(nm)}" /><span>${esc(EFFECT_LABELS[nm] || nm)}</span></label>`).join('')}
                </div>
            </div>
        `).join('');

        showDesktopModal('max-w-[840px] w-full', `
            <div class="w-full rounded-2xl border border-indigo-400/55 p-4 space-y-3 text-xs text-slate-100 shadow-2xl" style="background:linear-gradient(155deg,#1d1452 0%,#1a2248 55%,#142b47 100%);">
                <div class="flex items-center justify-between shrink-0">
                    <div class="flex items-center gap-2">
                        <span class="text-base">⚡</span>
                        <h3 class="text-base font-black text-amber-300">Tạo cấu hình render nhanh</h3>
                    </div>
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-white/10 hover:bg-rose-600 text-white font-bold">×</button>
                </div>

                <!-- Preset selector + Save name -->
                <div class="rounded-xl border border-sky-400/40 bg-[#14203b]/85 p-3 space-y-2 shrink-0">
                    <div class="flex flex-wrap items-center gap-2">
                        <span class="w-32 text-amber-300 font-bold shrink-0">Cấu hình có sẵn:</span>
                        <div class="flex-1 min-w-[200px]">${qpDropdownHtml('qpExistingSel', '', '➕ Tạo cấu hình mới', 'w-full')}</div>
                        <button type="button" id="qpDeleteBtn" disabled class="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-600 disabled:opacity-40 text-white font-semibold">Xóa</button>
                    </div>
                    <div class="flex flex-wrap items-center gap-2">
                        <span class="w-32 text-white font-bold shrink-0">Tên lưu cấu hình:</span>
                        <input id="qpName" placeholder="Ví dụ: Gem Highlight + 4K" maxlength="90" class="flex-1 min-w-[200px] rounded-lg bg-[#0d1629] border border-amber-300/50 focus:border-amber-300 px-3 py-1.5 text-white outline-none" />
                    </div>
                </div>

                <!-- 7-Tab Body (FIXED HEIGHT h-[480px] — NEVER SHRINKS ACROSS TABS!) -->
                <div class="flex gap-3 h-[480px]">
                    <div class="w-36 shrink-0 flex flex-col gap-1">
                        ${tabDefs.map((t, idx) => `<button type="button" data-qp-tab="${t.id}" class="qp-tab-btn text-left px-3 py-2.5 rounded-xl font-semibold text-xs transition ${idx === 0 ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow border border-white/60' : 'bg-[#192038] hover:bg-[#243054] text-slate-200 border border-slate-700/70'}">${t.label}</button>`).join('')}
                    </div>

                    <div class="flex-1 min-w-0 h-full rounded-xl border border-slate-700/80 bg-[#202833] p-3.5 overflow-y-auto custom-scrollbar space-y-3">
                        <!-- TAB 1: CẤU HÌNH CHUNG -->
                        <div data-qp-panel="general" class="space-y-3">
                            <div class="rounded-xl border border-slate-700/80 bg-[#19202b] p-3 space-y-2">
                                <div class="text-xs font-extrabold text-amber-300">Render và video</div>
                                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                    <div class="space-y-1"><span class="text-slate-300 block">Render bằng</span>${qpDropdownHtml('qpRenderMode', 'GPU Max (Hybrid)', 'GPU Max (Hybrid)')}</div>
                                    <div class="space-y-1"><span class="text-slate-300 block">Độ phân giải</span>${qpDropdownHtml('qpQuality', '1080p FHD', '1080p FHD')}</div>
                                    <div class="space-y-1"><span class="text-slate-300 block">Mẫu render</span>${qpDropdownHtml('qpRenderPreset', 'Small Size', 'Small Size')}</div>
                                    <div class="grid grid-cols-2 gap-2">
                                        <label class="space-y-1"><span class="text-slate-300">FPS</span><input id="qpFps" readonly value="30.0" class="w-full rounded-lg bg-slate-900/80 border border-slate-700 px-2.5 py-1.5 text-cyan-300 font-mono text-center" /></label>
                                        <label class="space-y-1"><span class="text-slate-300">Bitrate (Mbps)</span><input id="qpBitrate" readonly value="6.0" class="w-full rounded-lg bg-slate-900/80 border border-slate-700 px-2.5 py-1.5 text-cyan-300 font-mono text-center" /></label>
                                    </div>
                                    <label class="space-y-1"><span class="text-slate-300">Tốc độ</span><input id="qpSpeed" type="number" step="0.05" min="0.1" max="5" value="1" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Độ mờ (Opacity)</span><input id="qpOpacity" type="number" step="0.05" min="0" max="1" value="1" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Âm lượng video</span><input id="qpVolume" type="number" step="0.05" min="0" max="3" value="1" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Lặp video</span><input id="qpLoop" type="number" min="0" max="100" value="0" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Cắt đầu (giây)</span><input id="qpCutStart" type="number" step="0.5" min="0" max="86400" value="0" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Cắt đuôi (giây)</span><input id="qpCutEnd" type="number" step="0.5" min="0" max="86400" value="0" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Tự chia Part</span><input id="qpAutoPart" placeholder="Ví dụ: 5p hoặc 70-90" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Tiền tố Part</span><input id="qpPartPrefix" value="Part" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                </div>
                                <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                                    <label class="inline-flex items-center gap-1.5 text-amber-200 font-semibold cursor-pointer"><input id="qpSmartSplit" type="checkbox" class="accent-amber-400" /><span>Chia Part Thông Minh</span></label>
                                    <label class="inline-flex items-center gap-1.5 text-amber-200 font-semibold cursor-pointer"><input id="qpSmartSplitMax6" type="checkbox" class="accent-amber-400" /><span>Chia Part Thông Minh Max 6 Part</span></label>
                                    <label class="inline-flex items-center gap-1.5 cursor-pointer"><input id="qpFullTitlePart" type="checkbox" class="accent-cyan-400" /><span>Dùng đầy đủ tên video khi lưu Part</span></label>
                                    <label class="inline-flex items-center gap-1.5 cursor-pointer"><input id="qpSaveTxt" type="checkbox" class="accent-cyan-400" /><span>Lưu tên video gốc (.txt)</span></label>
                                    <label class="inline-flex items-center gap-1.5 cursor-pointer"><input id="qpNoSponsor" type="checkbox" class="accent-cyan-400" /><span>Tắt SponsorBlock</span></label>
                                </div>
                            </div>

                            <div class="rounded-xl border border-slate-700/80 bg-[#19202b] p-3 space-y-2.5">
                                <div class="text-xs font-extrabold text-amber-300">Khung hình và chế độ lách</div>
                                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                    <label class="space-y-1"><span class="text-slate-300">Scale chung (%)</span><input id="qpScalePct" type="number" min="10" max="500" value="100" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <div class="space-y-1"><span class="text-slate-300 block">Chế độ lách</span>${qpDropdownHtml('qpLachMode', 'Không dùng', 'Không dùng')}</div>
                                    <div id="qpOverlayWrap" class="hidden space-y-1"><span class="text-slate-300 block">Lách hình / Overlay</span>${qpDropdownHtml('qpOverlay', 'Không dùng', 'Không dùng')}</div>
                                    <div id="qpLachColorWrap" class="hidden space-y-1"><span class="text-slate-300 block">Hiệu ứng màu</span>${qpDropdownHtml('qpLachColor', 'Không chọn', 'Không chọn')}</div>
                                </div>
                                <div class="flex flex-wrap gap-4">
                                    <label class="inline-flex items-center gap-1.5 cursor-pointer"><input id="qpFlipH" type="checkbox" class="accent-cyan-400" /><span>Lật ngang video</span></label>
                                    <label class="inline-flex items-center gap-1.5 cursor-pointer"><input id="qpRounded" type="checkbox" checked class="accent-cyan-400" /><span>Bo góc video</span></label>
                                    <label class="inline-flex items-center gap-1.5 cursor-pointer"><input id="qpVideoBg" type="checkbox" class="accent-cyan-400" /><span>Dùng video gốc làm nền mờ</span></label>
                                </div>
                                <div id="qpRhythmWrap" class="hidden grid grid-cols-2 gap-2.5">
                                    <label class="space-y-1"><span class="text-slate-300">Đỉnh Nhịp Zoom (%)</span><input id="qpZoomPeak" type="number" min="1" max="100" value="12" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Chu kỳ Nhịp Zoom (giây)</span><input id="qpZoomCycle" type="number" step="0.5" min="0.2" max="60" value="8" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                </div>
                                <div id="qpJumpWrap" class="hidden space-y-2">
                                    <label class="space-y-1 block"><span class="text-slate-300">Mức Nhảy Zoom (%)</span><input id="qpJumpZoom" type="number" min="100" max="500" value="200" class="w-40 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <div class="grid grid-cols-4 gap-2">
                                        <label class="space-y-1"><span class="text-slate-400 text-[11px]">Gốc từ (s)</span><input id="qpNormMin" type="number" step="0.5" value="3" class="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1 text-white" /></label>
                                        <label class="space-y-1"><span class="text-slate-400 text-[11px]">Gốc đến (s)</span><input id="qpNormMax" type="number" step="0.5" value="5" class="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1 text-white" /></label>
                                        <label class="space-y-1"><span class="text-slate-400 text-[11px]">Zoom từ (s)</span><input id="qpZmMin" type="number" step="0.5" value="3" class="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1 text-white" /></label>
                                        <label class="space-y-1"><span class="text-slate-400 text-[11px]">Zoom đến (s)</span><input id="qpZmMax" type="number" step="0.5" value="5" class="w-full rounded bg-slate-950 border border-slate-700 px-2 py-1 text-white" /></label>
                                    </div>
                                </div>
                                <div id="qpPipWrap" class="hidden grid grid-cols-2 gap-2.5">
                                    <label class="space-y-1"><span class="text-slate-300">PiP Blur Nền (%)</span><input id="qpPipBg" type="number" min="100" max="500" value="200" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">PiP Blur Video (%)</span><input id="qpPipFg" type="number" min="10" max="200" value="80" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                </div>
                            </div>
                        </div>

                        <!-- TAB 2: EFFECT -->
                        <div data-qp-panel="effect" class="hidden space-y-2.5">
                            ${effectBoxesHtml}
                            <div id="qpCamZoomBox" class="rounded-xl border border-slate-700/80 bg-[#19202b] p-3 space-y-2 opacity-55 transition">
                                <div class="text-xs font-extrabold text-amber-300">Camera di chuyển + Zoom</div>
                                <div class="grid grid-cols-2 gap-2.5">
                                    <label class="space-y-1"><span class="text-slate-300">Scale tối đa (%)</span><input id="qpCamZoomMax" type="number" step="0.5" min="1" max="1000" value="150" disabled class="qp-camz-inp w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white disabled:opacity-60" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Nhịp vào–ra (giây)</span><input id="qpCamZoomPeriod" type="number" step="0.5" min="0.2" max="600" value="8" disabled class="qp-camz-inp w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white disabled:opacity-60" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Giữ mức tối đa (giây)</span><input id="qpCamZoomHoldMax" type="number" step="0.5" min="0" max="600" value="2" disabled class="qp-camz-inp w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white disabled:opacity-60" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Giữ mức gốc (giây)</span><input id="qpCamZoomHoldBase" type="number" step="0.5" min="0" max="600" value="2" disabled class="qp-camz-inp w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white disabled:opacity-60" /></label>
                                </div>
                            </div>
                        </div>

                        <!-- TAB 3: CHỈNH MÀU (THANH KÉO SLIDERS) -->
                        <div data-qp-panel="color" class="hidden">
                            <div class="rounded-xl border border-slate-700/80 bg-[#19202b] p-4 space-y-4">
                                <div class="flex items-center justify-between">
                                    <div class="text-xs font-extrabold text-amber-300">Tinh chỉnh màu</div>
                                    <button type="button" id="qpColorResetBtn" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[11px] font-semibold text-cyan-200">↺ Đặt lại mặc định</button>
                                </div>
                                <div class="space-y-4">
                                    <div class="space-y-1.5">
                                        <div class="flex items-center justify-between text-xs"><span class="text-slate-200 font-semibold">Tương phản</span><span id="qpContrastVal" class="px-2 py-0.5 rounded bg-slate-900 border border-cyan-500/40 text-cyan-300 font-mono font-bold">1.00</span></div>
                                        <input id="qpContrast" type="range" step="0.05" min="0" max="3" value="1" class="w-full accent-cyan-400 cursor-pointer h-2 rounded-lg bg-slate-800" />
                                        <div class="flex justify-between text-[10px] text-slate-500 font-mono"><span>0.00</span><span>1.00 (Mặc định)</span><span>3.00</span></div>
                                    </div>
                                    <div class="space-y-1.5">
                                        <div class="flex items-center justify-between text-xs"><span class="text-slate-200 font-semibold">Độ sáng</span><span id="qpBrightnessVal" class="px-2 py-0.5 rounded bg-slate-900 border border-cyan-500/40 text-cyan-300 font-mono font-bold">0.00</span></div>
                                        <input id="qpBrightness" type="range" step="0.05" min="-1" max="1" value="0" class="w-full accent-amber-400 cursor-pointer h-2 rounded-lg bg-slate-800" />
                                        <div class="flex justify-between text-[10px] text-slate-500 font-mono"><span>-1.00</span><span>0.00 (Mặc định)</span><span>+1.00</span></div>
                                    </div>
                                    <div class="space-y-1.5">
                                        <div class="flex items-center justify-between text-xs"><span class="text-slate-200 font-semibold">Độ bão hòa</span><span id="qpSaturationVal" class="px-2 py-0.5 rounded bg-slate-900 border border-cyan-500/40 text-cyan-300 font-mono font-bold">1.00</span></div>
                                        <input id="qpSaturation" type="range" step="0.05" min="0" max="3" value="1" class="w-full accent-emerald-400 cursor-pointer h-2 rounded-lg bg-slate-800" />
                                        <div class="flex justify-between text-[10px] text-slate-500 font-mono"><span>0.00</span><span>1.00 (Mặc định)</span><span>3.00</span></div>
                                    </div>
                                    <div class="space-y-1.5">
                                        <div class="flex items-center justify-between text-xs"><span class="text-slate-200 font-semibold">Gamma</span><span id="qpGammaVal" class="px-2 py-0.5 rounded bg-slate-900 border border-cyan-500/40 text-cyan-300 font-mono font-bold">1.00</span></div>
                                        <input id="qpGamma" type="range" step="0.05" min="0.1" max="3" value="1" class="w-full accent-pink-400 cursor-pointer h-2 rounded-lg bg-slate-800" />
                                        <div class="flex justify-between text-[10px] text-slate-500 font-mono"><span>0.10</span><span>1.00 (Mặc định)</span><span>3.00</span></div>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <!-- TAB 4: TEXT -->
                        <div data-qp-panel="text" class="hidden space-y-3">
                            <div class="rounded-xl border border-slate-700/80 bg-[#19202b] p-3 space-y-2.5">
                                <div class="text-xs font-extrabold text-amber-300">Chọn lớp Text</div>
                                <div class="grid grid-cols-2 gap-2">
                                    ${TEXT_LAYERS.map((n) => `<label class="inline-flex items-center gap-1.5 cursor-pointer"><input type="checkbox" class="qp-txt-chk accent-cyan-400" value="${esc(n)}" /><span>${esc(n)}</span></label>`).join('')}
                                </div>
                                <div class="flex items-center gap-3 pt-1">
                                    <span class="text-amber-300 font-bold shrink-0">Ngôn ngữ lớp Text:</span>
                                    <div class="w-48">${qpDropdownHtml('qpTextLang', 'Auto', 'Auto')}</div>
                                </div>
                            </div>
                            <div id="qpTextDetailBox" class="hidden rounded-xl border border-slate-700/80 bg-[#19202b] p-3 space-y-2.5">
                                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                    <div class="space-y-1"><span class="text-amber-300 font-bold block">Đang chỉnh lớp</span>${qpDropdownHtml('qpTxtLayerSel', '', 'Chọn lớp')}</div>
                                    <div class="space-y-1"><span class="text-slate-300 block">Font chữ</span>${qpDropdownHtml('qpTxtFont', 'Tahoma', 'Tahoma')}</div>
                                    <label class="space-y-1"><span class="text-slate-300">Cỡ chữ</span><input id="qpTxtSize" type="number" min="8" max="200" value="40" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Độ mờ nền (%)</span><input id="qpTxtBoxOp" type="number" min="0" max="100" value="80" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Màu chữ</span><input id="qpTxtColor" type="color" value="#ffffff" class="w-full h-8 rounded bg-slate-950 border border-slate-700 cursor-pointer" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Màu nền</span><input id="qpTxtBoxColor" type="color" value="#000000" class="w-full h-8 rounded bg-slate-950 border border-slate-700 cursor-pointer" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Màu viền</span><input id="qpTxtOutColor" type="color" value="#000000" class="w-full h-8 rounded bg-slate-950 border border-slate-700 cursor-pointer" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Độ dày viền</span><input id="qpTxtOutSize" type="number" min="0" max="10" value="2" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Bo góc nền</span><input id="qpTxtRadius" type="number" min="0" max="50" value="12" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <div class="flex flex-wrap items-center gap-3 pt-4">
                                        <label class="inline-flex items-center gap-1 cursor-pointer"><input id="qpTxtOutline" type="checkbox" class="accent-cyan-400" /><span>Viền chữ</span></label>
                                        <label class="inline-flex items-center gap-1 cursor-pointer"><input id="qpTxtShadow" type="checkbox" class="accent-cyan-400" /><span>Đổ bóng</span></label>
                                        <label class="inline-flex items-center gap-1 cursor-pointer"><input id="qpTxtUpper" type="checkbox" class="accent-cyan-400" /><span>VIẾT HOA</span></label>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <!-- TAB 5: ADD PHỤ ĐỀ -->
                        <div data-qp-panel="subtitle" class="hidden space-y-3">
                            <div class="rounded-xl border border-slate-700/80 bg-[#19202b] p-3 space-y-3">
                                <label class="inline-flex items-center gap-2 text-amber-300 font-extrabold text-sm cursor-pointer"><input id="qpSubEnabled" type="checkbox" class="accent-amber-400 w-4 h-4" /><span>Thêm phụ đề tự động</span></label>
                                <div id="qpSubPanel" class="hidden grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-700/70">
                                    <div class="space-y-1"><span class="text-slate-300 block">Công cụ tách sub</span>${qpDropdownHtml('qpSubEngine', 'capcut_stt', 'CapCut Sub')}</div>
                                    <div class="space-y-1"><span class="text-slate-300 block">Font chữ</span>${qpDropdownHtml('qpSubFont', 'Impact', 'Impact')}</div>
                                    <label class="space-y-1"><span class="text-slate-300">Cỡ chữ</span><input id="qpSubSize" type="number" min="8" max="200" value="60" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <div class="space-y-1"><span class="text-slate-300 block">Hiệu ứng</span>${qpDropdownHtml('qpSubEffect', 'Pop-up (1 chữ)', 'Pop-up (1 chữ)')}</div>
                                    <label class="space-y-1"><span class="text-slate-300">Màu chữ</span><input id="qpSubColor" type="color" value="#ffff00" class="w-full h-8 rounded bg-slate-950 border border-slate-700 cursor-pointer" /></label>
                                    <div class="space-y-1"><span class="text-slate-300 block">Vị trí</span>${qpDropdownHtml('qpSubPos', 'bottom', 'Dưới')}</div>
                                    <label class="space-y-1"><span class="text-slate-300">Lề dọc (px)</span><input id="qpSubMargin" type="number" min="0" max="1000" value="50" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Độ dày viền</span><input id="qpSubOutW" type="number" min="0" max="3" value="2" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Màu viền</span><input id="qpSubOutColor" type="color" value="#000000" class="w-full h-8 rounded bg-slate-950 border border-slate-700 cursor-pointer" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Màu nền hộp</span><input id="qpSubBgColor" type="color" value="#000000" class="w-full h-8 rounded bg-slate-950 border border-slate-700 cursor-pointer" /></label>
                                    <label class="space-y-1"><span class="text-slate-300">Độ mờ nền (%)</span><input id="qpSubBgOp" type="number" min="0" max="100" value="70" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                    <div class="flex flex-col justify-center gap-1.5">
                                        <label class="inline-flex items-center gap-1.5 cursor-pointer"><input id="qpSubOutline" type="checkbox" checked class="accent-cyan-400" /><span>Viền chữ</span></label>
                                        <label class="inline-flex items-center gap-1.5 cursor-pointer"><input id="qpSubBg" type="checkbox" checked class="accent-cyan-400" /><span>Nền hộp</span></label>
                                        <label class="inline-flex items-center gap-1.5 cursor-pointer"><input id="qpSubSkipMusic" type="checkbox" class="accent-cyan-400" /><span>Bỏ qua sub nếu video chủ yếu là nhạc</span></label>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <!-- TAB 6: ÂM THANH -->
                        <div data-qp-panel="audio" class="hidden">
                            <div class="rounded-xl border border-slate-700/80 bg-[#19202b] p-3.5 space-y-3">
                                <div class="text-xs font-extrabold text-amber-300">Cấu hình âm thanh</div>
                                <label class="inline-flex items-center gap-2 text-cyan-300 font-semibold cursor-pointer"><input id="qpAudioCheck" type="checkbox" class="accent-cyan-400" /><span>Kiểm tra intro / outro trước render</span></label>
                                <div class="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                                    ${AUDIO_MODES.map((a) => `<label class="inline-flex items-center gap-1.5 cursor-pointer"><input type="checkbox" class="qp-aud accent-emerald-400" value="${esc(a)}" /><span>${esc(a)}</span></label>`).join('')}
                                </div>
                            </div>
                        </div>

                        <!-- TAB 7: AI AUTO -->
                        <div data-qp-panel="ai" class="hidden">
                            <div class="rounded-xl border border-slate-700/80 bg-[#19202b] p-3.5 space-y-3">
                                <div class="text-xs font-extrabold text-amber-300">Chọn Đúng Một Chế Độ AI</div>
                                <div class="flex flex-wrap gap-4">
                                    <label class="inline-flex items-center gap-1.5 font-semibold cursor-pointer"><input type="radio" name="qpAiMode" value="none" checked class="accent-cyan-400" /><span>Không Dùng AI</span></label>
                                    <label class="inline-flex items-center gap-1.5 font-semibold cursor-pointer"><input type="radio" name="qpAiMode" value="highlight" class="accent-amber-400" /><span>Gem Highlight</span></label>
                                    <label class="inline-flex items-center gap-1.5 font-semibold cursor-pointer"><input type="radio" name="qpAiMode" value="part" class="accent-emerald-400" /><span>Gem Part</span></label>
                                </div>
                                <div id="qpAiModelNote" class="hidden text-amber-300 font-bold text-xs">Model Gemini: Nhanh (Mặc Định)</div>
                                <div id="qpAiHighWrap" class="hidden grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                    <div class="space-y-1"><span class="text-slate-300 block">Chế Độ Gem Highlight</span>${qpDropdownHtml('qpHighMode', 'smart', 'Thông Minh')}</div>
                                    <div class="space-y-1"><span class="text-slate-300 block">Số Part Highlight</span>${qpDropdownHtml('qpHighCount', '0', 'Tự Động')}</div>
                                </div>
                                <div id="qpAiPartWrap" class="hidden grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                    <div class="space-y-1"><span class="text-slate-300 block">Chế Độ Chia Gem Part</span>${qpDropdownHtml('qpPartMode', 'auto_max12', 'Max 12 Part')}</div>
                                    <label id="qpPartFixedWrap" class="hidden space-y-1"><span class="text-slate-300">Số Part Cố Định</span><input id="qpPartFixedCnt" type="number" min="1" max="30" value="9" class="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-white" /></label>
                                </div>
                                <label id="qpAiQcWrap" class="hidden inline-flex items-center gap-2 text-emerald-300 font-semibold cursor-pointer"><input id="qpGemQc" type="checkbox" checked class="accent-emerald-400" /><span>Bật Kiểm Tra Chất Lượng (QC)</span></label>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Footer -->
                <div class="flex items-center justify-end gap-2 pt-1 shrink-0">
                    <button type="button" onclick="document.getElementById('tfModalCheckResult').classList.add('hidden')" class="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-white font-semibold text-xs">Hủy</button>
                    <button type="button" id="qpPreviewBtn" class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs">▶ Render thử</button>
                    <button type="button" id="qpSaveBtn" class="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 border border-emerald-300/60 text-white font-semibold text-xs shadow">💾 Lưu cấu hình</button>
                </div>
            </div>
        `);

        // Custom gradient dropdown registry (exact same .tf-util-menu style as PIA/SOCKS5 server menu!)
        const qpSelectOptionGetters = {};
        const setQpSelectVal = (id, val) => {
            const inp = byId(id);
            const lbl = byId(id + 'Lbl');
            if (inp) inp.value = String(val ?? '');
            const getter = qpSelectOptionGetters[id];
            const opts = typeof getter === 'function' ? getter() : (getter || []);
            const found = opts.find((o) => String(o.value) === String(val ?? ''));
            if (lbl) lbl.textContent = found ? found.label : String(val ?? '');
        };
        const wireQpSelect = (id, optionsOrGetter, { minWidth = 170, onChange = null } = {}) => {
            qpSelectOptionGetters[id] = optionsOrGetter;
            const btn = byId(id + 'Btn');
            if (!btn) return;
            btn.onclick = (e) => {
                e.stopPropagation();
                const cur = String(byId(id)?.value ?? '');
                const opts = typeof optionsOrGetter === 'function' ? optionsOrGetter() : (optionsOrGetter || []);
                if (!opts.length) return;
                const html = opts.map((o) => `<button type="button" data-qpsel-v="${esc(o.value)}" class="tf-util-item ${String(o.value) === cur ? 'active' : ''}"><span>${esc(o.label)}</span></button>`).join('');
                openCustomDropdown(btn, html, { align: 'center', minWidth: Math.max(minWidth, Math.round(btn.getBoundingClientRect().width)), key: 'qp:' + id });
                byId('tfCustomDropdownMenu')?.querySelectorAll('[data-qpsel-v]').forEach((item) => {
                    item.onclick = (ev) => {
                        ev.stopPropagation();
                        const val = item.getAttribute('data-qpsel-v') ?? '';
                        closeFloatingMenus();
                        setQpSelectVal(id, val);
                        if (onChange) onChange(val);
                    };
                });
            };
        };

        const toOpts = (arr, labelMap = null) => arr.map((v) => ({ value: v, label: labelMap ? (labelMap[v] || v) : v }));

        // Tab switcher
        const switchQpTab = (tid) => {
            activeTab = tid;
            document.querySelectorAll('.qp-tab-btn').forEach((b) => {
                const on = b.getAttribute('data-qp-tab') === tid;
                b.className = 'qp-tab-btn text-left px-3 py-2.5 rounded-xl font-semibold text-xs transition ' +
                    (on ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow border border-white/60' : 'bg-[#192038] hover:bg-[#243054] text-slate-200 border border-slate-700/70');
            });
            document.querySelectorAll('[data-qp-panel]').forEach((p) => {
                p.classList.toggle('hidden', p.getAttribute('data-qp-panel') !== tid);
            });
        };
        document.querySelectorAll('.qp-tab-btn').forEach((b) => { b.onclick = () => switchQpTab(b.getAttribute('data-qp-tab')); });

        // Dynamic visibility syncs
        const syncTemplate = () => {
            const [f, br] = TEMPLATE_RATES[byId('qpRenderPreset')?.value] || [30.0, 6.0];
            if (byId('qpFps')) byId('qpFps').value = f.toFixed(1);
            if (byId('qpBitrate')) byId('qpBitrate').value = br.toFixed(1);
        };
        const syncLach = () => {
            const m = byId('qpLachMode')?.value || 'Không dùng';
            const en = m !== 'Không dùng';
            byId('qpOverlayWrap')?.classList.toggle('hidden', !en);
            byId('qpLachColorWrap')?.classList.toggle('hidden', !m.includes('Màu'));
            byId('qpRhythmWrap')?.classList.toggle('hidden', !m.startsWith('Nhịp Zoom'));
            byId('qpJumpWrap')?.classList.toggle('hidden', !m.startsWith('Nhảy Zoom'));
            byId('qpPipWrap')?.classList.toggle('hidden', m !== 'PiP Blur');
        };
        const syncCamZoomBox = () => {
            const camChk = document.querySelector('.qp-eff[value="Camera di chuyển + Zoom"]');
            const on = Boolean(camChk?.checked);
            byId('qpCamZoomBox')?.classList.toggle('opacity-55', !on);
            document.querySelectorAll('.qp-camz-inp').forEach((inp) => { inp.disabled = !on; });
        };
        const syncColorReadouts = () => {
            [['qpContrast', 'qpContrastVal', 1], ['qpBrightness', 'qpBrightnessVal', 0], ['qpSaturation', 'qpSaturationVal', 1], ['qpGamma', 'qpGammaVal', 1]].forEach(([id, lblId, def]) => {
                const v = Number(byId(id)?.value ?? def);
                const lbl = byId(lblId);
                if (lbl) lbl.textContent = (Number.isFinite(v) ? v : def).toFixed(2);
            });
        };
        ['qpContrast', 'qpBrightness', 'qpSaturation', 'qpGamma'].forEach((id) => {
            byId(id)?.addEventListener('input', syncColorReadouts);
        });
        byId('qpColorResetBtn')?.addEventListener('click', () => {
            if (byId('qpContrast')) byId('qpContrast').value = 1;
            if (byId('qpBrightness')) byId('qpBrightness').value = 0;
            if (byId('qpSaturation')) byId('qpSaturation').value = 1;
            if (byId('qpGamma')) byId('qpGamma').value = 1;
            syncColorReadouts();
        });

        const syncAi = () => {
            const mode = document.querySelector('input[name="qpAiMode"]:checked')?.value || 'none';
            const hi = mode === 'highlight';
            const pa = mode === 'part';
            const split = byId('qpSmartSplit');
            const splitMax6 = byId('qpSmartSplitMax6');
            if (hi || pa) {
                if (split) split.checked = false;
                if (splitMax6) splitMax6.checked = false;
            }
            if (byId('qpAutoPart')) byId('qpAutoPart').disabled = Boolean(split?.checked || splitMax6?.checked || hi || pa);
            byId('qpAiModelNote')?.classList.toggle('hidden', !(hi || pa));
            byId('qpAiHighWrap')?.classList.toggle('hidden', !hi);
            byId('qpAiPartWrap')?.classList.toggle('hidden', !pa);
            byId('qpPartFixedWrap')?.classList.toggle('hidden', !(pa && byId('qpPartMode')?.value === 'fixed'));
            byId('qpAiQcWrap')?.classList.toggle('hidden', !(hi || pa));
        };
        const storeActiveTxt = () => {
            if (!activeTextKey) return;
            textConfigs[activeTextKey] = {
                ...(textConfigs[activeTextKey] || {}),
                font: byId('qpTxtFont')?.value || 'Tahoma',
                size: Number(byId('qpTxtSize')?.value || 40),
                color: (byId('qpTxtColor')?.value || '#ffffff').toUpperCase(),
                box: (byId('qpTxtBoxColor')?.value || '#000000').toUpperCase(),
                box_opacity: Number(byId('qpTxtBoxOp')?.value || 0),
                box_bg_enabled: Number(byId('qpTxtBoxOp')?.value || 0) > 0,
                has_outline: Boolean(byId('qpTxtOutline')?.checked),
                outline_color: (byId('qpTxtOutColor')?.value || '#000000').toUpperCase(),
                outline_size: Number(byId('qpTxtOutSize')?.value || 2),
                has_shadow: Boolean(byId('qpTxtShadow')?.checked),
                uppercase: Boolean(byId('qpTxtUpper')?.checked),
                border_radius: Number(byId('qpTxtRadius')?.value || 12),
            };
        };
        const loadActiveTxt = (k) => {
            activeTextKey = k || '';
            if (!k) return;
            const c = textConfigs[k] || {};
            setQpSelectVal('qpTxtFont', c.font || 'Tahoma');
            if (byId('qpTxtSize')) byId('qpTxtSize').value = c.size ?? 40;
            if (byId('qpTxtColor')) byId('qpTxtColor').value = (c.color || '#ffffff').slice(0, 7);
            if (byId('qpTxtBoxColor')) byId('qpTxtBoxColor').value = (c.box || '#000000').slice(0, 7);
            if (byId('qpTxtBoxOp')) byId('qpTxtBoxOp').value = c.box_opacity ?? 80;
            if (byId('qpTxtOutline')) byId('qpTxtOutline').checked = Boolean(c.has_outline);
            if (byId('qpTxtOutColor')) byId('qpTxtOutColor').value = (c.outline_color || '#000000').slice(0, 7);
            if (byId('qpTxtOutSize')) byId('qpTxtOutSize').value = c.outline_size ?? 2;
            if (byId('qpTxtShadow')) byId('qpTxtShadow').checked = Boolean(c.has_shadow);
            if (byId('qpTxtUpper')) byId('qpTxtUpper').checked = Boolean(c.uppercase);
            if (byId('qpTxtRadius')) byId('qpTxtRadius').value = c.border_radius ?? 12;
        };
        let currentPickedTextLayers = [];
        const refreshTextLayers = () => {
            storeActiveTxt();
            currentPickedTextLayers = Array.from(document.querySelectorAll('.qp-txt-chk:checked')).map((c) => c.value);
            byId('qpTextDetailBox')?.classList.toggle('hidden', !currentPickedTextLayers.length);
            const nextKey = currentPickedTextLayers.includes(activeTextKey) ? activeTextKey : (currentPickedTextLayers[0] || '');
            setQpSelectVal('qpTxtLayerSel', nextKey);
            loadActiveTxt(nextKey);
        };

        const handleExistingPresetChange = async (nm) => {
            if (byId('qpDeleteBtn')) byId('qpDeleteBtn').disabled = !nm;
            if (!nm) {
                if (byId('qpName')) byId('qpName').value = '';
                loadIntoForm({});
                return;
            }
            try {
                const r = await withOverlay('Đang nạp cấu hình...', nm, () => apiCmd('get_preset', { name: nm }));
                if (byId('qpName')) byId('qpName').value = r.name || nm;
                loadIntoForm(r.data || {});
            } catch (err) { toast(err.message, 'error'); }
        };

        // Wire ALL 17 custom gradient dropdowns!
        wireQpSelect('qpExistingSel', [{ value: '', label: '➕ Tạo cấu hình mới' }].concat(presets.map((p) => ({ value: p.name, label: `⚙️ ${p.name}` }))), { minWidth: 260, onChange: handleExistingPresetChange });
        wireQpSelect('qpRenderMode', toOpts(['GPU Max (Hybrid)', 'GPU', 'CPU']), { minWidth: 180 });
        wireQpSelect('qpQuality', toOpts(['1080p FHD', '720p HD', '1440p 2K', '2160p 4K']), { minWidth: 160 });
        wireQpSelect('qpRenderPreset', toOpts(['Small Size', 'Fast Encode', 'Balanced', 'High Quality']), { minWidth: 160, onChange: syncTemplate });
        wireQpSelect('qpLachMode', toOpts(LACH_MODES), { minWidth: 210, onChange: syncLach });
        wireQpSelect('qpOverlay', toOpts(['Không dùng'].concat(overlays)), { minWidth: 180 });
        wireQpSelect('qpLachColor', [{ value: 'Không chọn', label: 'Không chọn' }].concat(ALL_EFFECTS.map((ef) => ({ value: ef, label: EFFECT_LABELS[ef] || ef }))), { minWidth: 190 });
        wireQpSelect('qpTextLang', toOpts(['Auto', 'Tiếng Anh', 'Tiếng Indonesia', 'Tiếng Hàn', 'Tiếng Nhật', 'Tiếng Đức']), { minWidth: 180 });
        wireQpSelect('qpTxtLayerSel', () => toOpts(currentPickedTextLayers), { minWidth: 170, onChange: (val) => { storeActiveTxt(); loadActiveTxt(val); } });
        wireQpSelect('qpTxtFont', toOpts(FONTS), { minWidth: 170 });
        wireQpSelect('qpSubEngine', [{ value: 'capcut_stt', label: 'CapCut Sub' }, { value: 'whisperx', label: 'Whisper X' }], { minWidth: 170 });
        wireQpSelect('qpSubFont', toOpts(FONTS), { minWidth: 170 });
        wireQpSelect('qpSubEffect', toOpts(['Không có', 'Mờ dần (Fade-in)', 'TikTok Style', 'Pop-up (1 chữ)', 'CapCut Glow Pop']), { minWidth: 180 });
        wireQpSelect('qpSubPos', [{ value: 'bottom', label: 'Dưới' }, { value: 'middle', label: 'Giữa' }, { value: 'top', label: 'Trên' }], { minWidth: 140 });
        wireQpSelect('qpHighMode', [{ value: 'smart', label: 'Thông Minh' }, { value: 'standard', label: 'Tiêu Chuẩn' }, { value: 'viral', label: 'Lan Truyền' }, { value: 'story', label: 'Chọn Lọc Câu Chuyện' }], { minWidth: 190 });
        wireQpSelect('qpHighCount', [{ value: '0', label: 'Tự Động' }, { value: '3', label: '3 Part Hay Nhất' }, { value: '6', label: '6 Part Hay Nhất' }], { minWidth: 170 });
        wireQpSelect('qpPartMode', [{ value: 'auto_max12', label: 'Max 12 Part' }, { value: 'auto_over12', label: 'Vượt 12 Part' }, { value: 'fixed', label: 'Cố Định Số Part' }], { minWidth: 180, onChange: syncAi });

        byId('qpSubEnabled')?.addEventListener('change', (e) => byId('qpSubPanel')?.classList.toggle('hidden', !e.target.checked));
        const splitToggleIds = ['qpSmartSplit', 'qpSmartSplitMax6'];
        for (const id of splitToggleIds) {
            byId(id)?.addEventListener('change', (event) => {
                if (event.target.checked) {
                    const other = byId(splitToggleIds.find((candidate) => candidate !== id));
                    if (other) other.checked = false;
                    const noAi = document.querySelector('input[name="qpAiMode"][value="none"]');
                    if (noAi) noAi.checked = true;
                }
                syncAi();
            });
        }
        document.querySelectorAll('input[name="qpAiMode"]').forEach((r) => { r.onchange = syncAi; });
        document.querySelectorAll('.qp-txt-chk').forEach((c) => { c.onchange = refreshTextLayers; });
        // Mutual exclusions matching desktop app
        document.querySelectorAll('.qp-aud').forEach((c) => {
            c.onchange = () => {
                if (c.checked && c.value === 'Hạ tông') { const o = document.querySelector('.qp-aud[value="Tăng tông"]'); if (o) o.checked = false; }
                if (c.checked && c.value === 'Tăng tông') { const o = document.querySelector('.qp-aud[value="Hạ tông"]'); if (o) o.checked = false; }
            };
        });
        document.querySelectorAll('.qp-eff').forEach((c) => {
            c.onchange = () => {
                if (c.checked && c.value === 'Màu HSL ngẫu nhiên') { const o = document.querySelector('.qp-eff[value="Lệch màu lách"]'); if (o) o.checked = false; }
                if (c.checked && c.value === 'Lệch màu lách') { const o = document.querySelector('.qp-eff[value="Màu HSL ngẫu nhiên"]'); if (o) o.checked = false; }
                if (c.value === 'Camera di chuyển + Zoom') syncCamZoomBox();
            };
        });

        const loadIntoForm = (d) => {
            loadedRaw = Object.assign({}, d || {});
            const set = (id, v) => { const el = byId(id); if (el) el.value = v; };
            const chk = (id, v) => { const el = byId(id); if (el) el.checked = Boolean(v); };
            setQpSelectVal('qpRenderMode', d.render_mode || 'GPU Max (Hybrid)');
            setQpSelectVal('qpQuality', d.quality || '1080p FHD');
            setQpSelectVal('qpRenderPreset', d.preset || 'Small Size');
            syncTemplate();
            set('qpSpeed', d.speed ?? 1);
            set('qpOpacity', d.opacity ?? 1);
            set('qpVolume', d.volume ?? 1);
            set('qpLoop', d.loop ?? 0);
            set('qpCutStart', d.cut_start ?? 0);
            set('qpCutEnd', d.cut_end ?? 0);
            set('qpAutoPart', d.auto_part_text || '');
            set('qpPartPrefix', d.part_prefix || 'Part');
            chk('qpSmartSplit', d.smart_split && !d.smart_split_max6);
            chk('qpSmartSplitMax6', d.smart_split_max6);
            chk('qpFullTitlePart', d.full_title_part_names);
            chk('qpSaveTxt', d.save_source_name_txt);
            chk('qpNoSponsor', d.disable_sponsorblock);
            set('qpScalePct', d.scale_pct_val ?? 100);
            setQpSelectVal('qpLachMode', d.lach_mode || 'Không dùng');
            setQpSelectVal('qpOverlay', d.overlay_name || 'Không dùng');
            setQpSelectVal('qpLachColor', d.lach_color_effect || 'Không chọn');
            chk('qpFlipH', d.flip_h);
            chk('qpRounded', d.video_rounded_corners ?? true);
            chk('qpVideoBg', d.video_to_bg);
            set('qpZoomPeak', d.nhip_zoom_peak ?? 12);
            set('qpZoomCycle', d.nhip_zoom_cycle ?? 8);
            set('qpJumpZoom', d.nhay_zoom_max ?? 200);
            set('qpNormMin', d.nhay_zoom_normal_min ?? 3);
            set('qpNormMax', d.nhay_zoom_normal_max ?? 5);
            set('qpZmMin', d.nhay_zoom_zoomed_min ?? 3);
            set('qpZmMax', d.nhay_zoom_zoomed_max ?? 5);
            set('qpPipBg', d.pip_blur_bg_scale ?? 200);
            set('qpPipFg', d.pip_blur_fg_scale ?? 80);
            syncLach();

            const effSet = new Set(d.selected_effects || []);
            document.querySelectorAll('.qp-eff').forEach((c) => { c.checked = effSet.has(c.value); });
            set('qpCamZoomMax', d.camera_zoom_max ?? 150);
            set('qpCamZoomPeriod', d.camera_zoom_period ?? 8);
            set('qpCamZoomHoldMax', d.camera_zoom_hold_max ?? 2);
            set('qpCamZoomHoldBase', d.camera_zoom_hold_base ?? 2);
            syncCamZoomBox();

            set('qpContrast', d.contrast ?? 1);
            set('qpBrightness', d.brightness ?? 0);
            set('qpSaturation', d.saturation ?? 1);
            set('qpGamma', d.gamma ?? 1);
            syncColorReadouts();

            if (d.text_configs && typeof d.text_configs === 'object') {
                textConfigs = Object.assign({}, textConfigs, d.text_configs);
            }
            setQpSelectVal('qpTextLang', d.text_language || 'Auto');
            const txtSet = new Set(d.selected_text_options || []);
            activeTextKey = '';
            document.querySelectorAll('.qp-txt-chk').forEach((c) => { c.checked = txtSet.has(c.value); });
            refreshTextLayers();

            chk('qpSubEnabled', d.subtitle_enabled);
            byId('qpSubPanel')?.classList.toggle('hidden', !d.subtitle_enabled);
            setQpSelectVal('qpSubEngine', d.subtitle_engine || 'capcut_stt');
            setQpSelectVal('qpSubFont', d.subtitle_font || 'Impact');
            set('qpSubSize', d.subtitle_size ?? 60);
            set('qpSubColor', (d.subtitle_color || '#ffff00').slice(0, 7));
            setQpSelectVal('qpSubEffect', d.text_configs?.['Phụ Đề Tự Động']?.effect || 'Pop-up (1 chữ)');
            chk('qpSubOutline', (d.subtitle_outline_width ?? 2) > 0);
            set('qpSubOutColor', (d.subtitle_outline_color || '#000000').slice(0, 7));
            set('qpSubOutW', d.subtitle_outline_width ?? 2);
            chk('qpSubBg', d.subtitle_bg_box ?? true);
            set('qpSubBgColor', (d.subtitle_bg_color || '#000000').slice(0, 7));
            set('qpSubBgOp', d.subtitle_bg_opacity ?? 70);
            setQpSelectVal('qpSubPos', d.subtitle_position || 'bottom');
            set('qpSubMargin', d.subtitle_margin_v ?? 50);
            chk('qpSubSkipMusic', d.subtitle_skip_music);

            chk('qpAudioCheck', d.audio_check);
            const am = d.audio_modes || {};
            document.querySelectorAll('.qp-aud').forEach((c) => { c.checked = Boolean(am[c.value]); });

            const aiVal = d.gem_highlight ? 'highlight' : (d.gem_part ? 'part' : 'none');
            const aiRadio = document.querySelector(`input[name="qpAiMode"][value="${aiVal}"]`);
            if (aiRadio) aiRadio.checked = true;
            setQpSelectVal('qpHighMode', d.gem_high_mode || 'smart');
            setQpSelectVal('qpHighCount', String(d.ai_best_high_count || 0));
            setQpSelectVal('qpPartMode', d.gem_part_count_mode || 'auto_max12');
            set('qpPartFixedCnt', d.gem_part_fixed_count ?? 9);
            chk('qpGemQc', d.gem_high_qc_enabled ?? d.gem_part_qc_enabled ?? true);
            syncAi();
        };

        const collectPayload = () => {
            storeActiveTxt();
            const scaleVal = Number(byId('qpScalePct')?.value || 100);
            const jz = Number(byId('qpJumpZoom')?.value || 200);
            const nMin = Number(byId('qpNormMin')?.value || 3);
            const nMax = Number(byId('qpNormMax')?.value || 5);
            const zMin = Number(byId('qpZmMin')?.value || 3);
            const zMax = Number(byId('qpZmMax')?.value || 5);
            const lcEff = byId('qpLachColor')?.value || 'Không chọn';
            const aiMode = document.querySelector('input[name="qpAiMode"]:checked')?.value || 'none';
            const highCnt = Number(byId('qpHighCount')?.value || 0);
            const partMode = byId('qpPartMode')?.value || 'auto_max12';
            const subEn = Boolean(byId('qpSubEnabled')?.checked);
            const selText = Array.from(document.querySelectorAll('.qp-txt-chk:checked')).map((c) => c.value);
            if (subEn && !selText.includes('Phụ Đề Tự Động')) selText.push('Phụ Đề Tự Động');
            const audModes = {};
            document.querySelectorAll('.qp-aud').forEach((c) => { audModes[c.value] = c.checked; });
            const subCfg = Object.assign({}, textConfigs['Phụ Đề Tự Động'] || {}, {
                font: byId('qpSubFont')?.value || 'Impact',
                size: Number(byId('qpSubSize')?.value || 60),
                color: (byId('qpSubColor')?.value || '#ffff00').toUpperCase(),
                effect: byId('qpSubEffect')?.value || 'Pop-up (1 chữ)',
                has_outline: Boolean(byId('qpSubOutline')?.checked),
                outline_color: (byId('qpSubOutColor')?.value || '#000000').toUpperCase(),
                outline_size: byId('qpSubOutline')?.checked ? Number(byId('qpSubOutW')?.value || 2) : 0,
                box_bg_enabled: Boolean(byId('qpSubBg')?.checked),
                box: (byId('qpSubBgColor')?.value || '#000000').toUpperCase(),
                box_opacity: byId('qpSubBg')?.checked ? Number(byId('qpSubBgOp')?.value || 70) : 0,
            });
            textConfigs['Phụ Đề Tự Động'] = subCfg;
            return Object.assign({}, loadedRaw, {
                camera_zoom_max: Number(byId('qpCamZoomMax')?.value || 150),
                camera_zoom_period: Number(byId('qpCamZoomPeriod')?.value || 8),
                camera_zoom_hold_max: Number(byId('qpCamZoomHoldMax')?.value || 2),
                camera_zoom_hold_base: Number(byId('qpCamZoomHoldBase')?.value || 2),
                render_mode: byId('qpRenderMode')?.value || 'GPU Max (Hybrid)',
                quality: byId('qpQuality')?.value || '1080p FHD',
                preset: byId('qpRenderPreset')?.value || 'Small Size',
                fps: Number(byId('qpFps')?.value || 30),
                bitrate: Number(byId('qpBitrate')?.value || 6),
                speed: Number(byId('qpSpeed')?.value || 1),
                opacity: Number(byId('qpOpacity')?.value || 1),
                volume: Number(byId('qpVolume')?.value || 1),
                loop: Number(byId('qpLoop')?.value || 0),
                cut_start: Math.round(Number(byId('qpCutStart')?.value || 0)),
                cut_end: Math.round(Number(byId('qpCutEnd')?.value || 0)),
                auto_part_text: byId('qpAutoPart')?.value.trim() || '',
                smart_split: Boolean(byId('qpSmartSplit')?.checked || byId('qpSmartSplitMax6')?.checked),
                smart_split_max6: Boolean(byId('qpSmartSplitMax6')?.checked),
                part_prefix: byId('qpPartPrefix')?.value.trim() || 'Part',
                full_title_part_names: Boolean(byId('qpFullTitlePart')?.checked),
                save_source_name_txt: Boolean(byId('qpSaveTxt')?.checked),
                disable_sponsorblock: Boolean(byId('qpNoSponsor')?.checked),
                text_language: byId('qpTextLang')?.value || 'Auto',
                scale_pct_mode: true,
                scale_pct_val: Math.round(scaleVal),
                scale_x: scaleVal / 100,
                scale_y: scaleVal / 100,
                flip_h: Boolean(byId('qpFlipH')?.checked),
                video_rounded_corners: Boolean(byId('qpRounded')?.checked),
                video_to_bg: Boolean(byId('qpVideoBg')?.checked),
                lach_mode: byId('qpLachMode')?.value || 'Không dùng',
                overlay_name: byId('qpOverlay')?.value || 'Không dùng',
                nhip_zoom_peak: Number(byId('qpZoomPeak')?.value || 12),
                nhip_zoom_cycle: Number(byId('qpZoomCycle')?.value || 8),
                nhay_zoom_max: jz, nhay_zoom_normal_min: nMin, nhay_zoom_normal_max: nMax, nhay_zoom_zoomed_min: zMin, nhay_zoom_zoomed_max: zMax,
                lach_flip_zoom_max: jz, lach_flip_zoom_normal_min: nMin, lach_flip_zoom_normal_max: nMax, lach_flip_zoom_zoomed_min: zMin, lach_flip_zoom_zoomed_max: zMax,
                lach_color_zoom_max: jz, lach_color_normal_min: nMin, lach_color_normal_max: nMax, lach_color_zoomed_min: zMin, lach_color_zoomed_max: zMax,
                lach_flip_color_zoom_max: jz, lach_flip_color_normal_min: nMin, lach_flip_color_normal_max: nMax, lach_flip_color_zoomed_min: zMin, lach_flip_color_zoomed_max: zMax,
                lach_color_effect: lcEff, lach_flip_color_effect: lcEff,
                pip_blur_bg_scale: Number(byId('qpPipBg')?.value || 200),
                pip_blur_fg_scale: Number(byId('qpPipFg')?.value || 80),
                contrast: Number(byId('qpContrast')?.value || 1),
                brightness: Number(byId('qpBrightness')?.value || 0),
                saturation: Number(byId('qpSaturation')?.value || 1),
                gamma: Number(byId('qpGamma')?.value || 1),
                selected_effects: Array.from(document.querySelectorAll('.qp-eff:checked')).map((c) => c.value),
                selected_text_options: selText,
                text_configs: textConfigs,
                audio_check: Boolean(byId('qpAudioCheck')?.checked),
                audio_modes: audModes,
                gem_highlight: aiMode === 'highlight',
                gem_part: aiMode === 'part',
                gem_high_model: 'nhanh', gem_part_model: 'nhanh',
                gem_high_mode: byId('qpHighMode')?.value || 'smart',
                ai_best_highlight: highCnt === 3 || highCnt === 6,
                ai_best_high_count: highCnt,
                gem_high_qc_enabled: Boolean(byId('qpGemQc')?.checked),
                gem_part_qc_enabled: Boolean(byId('qpGemQc')?.checked),
                gem_part_count_mode: partMode,
                gem_part_fixed_count_enabled: partMode === 'fixed',
                gem_part_fixed_count: Number(byId('qpPartFixedCnt')?.value || 9),
                subtitle_enabled: subEn,
                subtitle_engine: byId('qpSubEngine')?.value || 'capcut_stt',
                subtitle_font: subCfg.font,
                subtitle_size: subCfg.size,
                subtitle_color: subCfg.color,
                subtitle_outline_color: subCfg.outline_color,
                subtitle_outline_width: subCfg.outline_size,
                subtitle_bg_box: subCfg.box_bg_enabled,
                subtitle_bg_color: subCfg.box,
                subtitle_bg_opacity: subCfg.box_opacity,
                subtitle_position: byId('qpSubPos')?.value || 'bottom',
                subtitle_margin_v: Number(byId('qpSubMargin')?.value || 50),
                subtitle_skip_music: Boolean(byId('qpSubSkipMusic')?.checked),
                cut_highlight: false,
            });
        };

        byId('qpDeleteBtn')?.addEventListener('click', async () => {
            const nm = byId('qpExistingSel')?.value;
            if (!nm || !confirm(`Xóa cấu hình "${nm}"?`)) return;
            try {
                await apiCmd('delete_preset', { name: nm });
                toast(`Đã xóa cấu hình "${nm}".`, 'success');
                await refreshState(false);
                openQuickPresetModal('');
            } catch (err) { toast(err.message, 'error'); }
        });
        byId('qpSaveBtn')?.addEventListener('click', async () => {
            const nm = byId('qpName')?.value.trim();
            if (!nm) return toast('Nhập tên lưu cấu hình trước.', 'warn');
            try {
                await withOverlay('Đang lưu cấu hình...', nm, () => apiCmd('save_preset', { name: nm, data: collectPayload() }));
                toast(`Đã lưu cấu hình "${nm}"!`, 'success');
                byId('tfModalCheckResult').classList.add('hidden');
                refreshState(false);
            } catch (err) { toast(err.message, 'error'); }
        });
        byId('qpPreviewBtn')?.addEventListener('click', () => {
            const presetName = byId('qpExistingSel')?.value || '';
            const draft = collectPayload();
            openDirBrowser('', true, async (videoPath) => {
                try {
                    await apiCmd('test_render_draft', { preset_name: presetName, video_path: videoPath, data: draft });
                    toast('Đang render thử cấu hình đang chỉnh…', 'info');
                    switchLeftNav('auto_dedup');
                    switchAutoSubTab('monitor');
                } catch (e) {
                    const message = e.message.includes('test_render_draft') ? 'Cần mở lại Web Agent bản mới để render thử cấu hình đang chỉnh.' : e.message;
                    toast(message, 'error');
                }
            });
        });

        loadIntoForm({});
        if (initialPresetName) {
            setQpSelectVal('qpExistingSel', initialPresetName);
            handleExistingPresetChange(initialPresetName);
        }
    }

    byId('tfYtOpenEditorBtn')?.addEventListener('click', async () => {
        const agentId = latestState?.agent_id || latestState?.snapshot?.machine?.agent_id;
        if (!agentId) {
            toast('Hãy kết nối PC với TikFlow Web Agent trước.', 'error');
            return;
        }
        try {
            const result = await apiCmd('launch_preset_editor', {}, 10, agentId);
            toast(result?.existing ? 'TikFlow Preset Editor đang mở trên PC đã chọn.' : 'Đã gửi lệnh mở TikFlow Preset Editor trên PC đã chọn.', 'success');
        } catch (error) {
            const message = error.message.includes('launch_preset_editor') ? 'PC đang chạy Web Agent cũ. Cần khởi động lại bằng bản Web Agent đã cập nhật.' : error.message;
            toast(message, 'error');
        }
    });
    byId('tfYtQuickPresetBtn')?.addEventListener('click', () => openQuickPresetModal());

    // Tab 5 Auto Dedup & Monitor
    document.querySelectorAll('[data-tf-autotab]').forEach((b) => {
        b.onclick = () => switchAutoSubTab(b.getAttribute('data-tf-autotab'));
    });
    for (const [id, key] of Object.entries({ tfDedupEnabled: 'enabled', tfDedupAppeal: 'autoAppealFyp', tfDedupInterval: 'intervalMin', tfDedupAction: 'action' })) {
        byId(id)?.addEventListener('change', async (event) => {
            const input = event.currentTarget;
            const isSwitch = input.type === 'checkbox';
            const value = isSwitch ? input.checked : input.value;
            if (isSwitch) input.nextElementSibling.textContent = value ? 'Đang bật' : 'Đang tắt';
            input.disabled = true;
            try {
                const result = await apiCmd('auto_dedup_save_config', { [key]: value });
                await refreshState(false);
                const cfg = latestState?.snapshot?.auto_dedup?.config;
                if (cfg && result.config?.[key] !== undefined) cfg[key] = result.config[key];
            } catch (e) { toast(e.message, 'error'); }
            finally {
                input.disabled = false;
                renderAll();
            }
        });
    }
    function openDedupGroupMenu(event) {
        event.stopPropagation();
        const snap = latestState?.snapshot || {};
        const items = (snap.groups || []).map((g) => {
            const count = (snap.channels || []).filter((c) => c.group_id === g.id).length;
            const flag = regionFlagImg(g.country_region, 'w-4 h-3', '');
            return `<button type="button" data-tf-dd-group="${esc(g.id)}" class="tf-util-item">${flag}<span>${esc(g.name)} (${count} kênh)</span></button>`;
        }).join('');
        openCustomDropdown(event.currentTarget, items || '<div class="px-3 py-1.5 text-xs text-slate-400">Chưa có nhóm</div>', { minWidth: 150 });
        byId('tfCustomDropdownMenu')?.querySelectorAll('[data-tf-dd-group]').forEach((button) => {
            button.onclick = () => {
                closeFloatingMenus();
                dedupGroupId = button.dataset.tfDdGroup;
                byId('tfDedupWatchScroll').scrollTop = 0;
                renderAutoMonitor(latestState?.snapshot || {});
            };
        });
    }
    function openDedupAddDialog() {
        const snap = latestState?.snapshot || {};
        const groups = snap.groups || [];
        const existing = new Set((snap.auto_dedup?.watch_list || []).map((row) => row.profile_id));
        showDesktopModal('max-w-xl', `<section class="tf-dd-card text-white">
            <h3 class="text-sky-400 font-bold text-lg mb-3">+ Thêm nick</h3>
            <div class="tf-dd-tile"><span>Nhóm kênh</span><select id="tfDedupAddPick"><option value="">Chọn nhóm</option>${groups.map((g) => `<option value="${esc(g.id)}" data-group-region="${esc(g.country_region || '')}">${esc(g.name)}</option>`).join('')}</select></div>
            <div id="tfDedupAddRows" class="my-3 max-h-[50vh] overflow-y-auto overscroll-contain custom-scrollbar"></div>
            <div class="flex justify-end gap-2"><button id="tfDedupAddCancel" type="button" class="tf-btn bg-slate-700">Hủy</button><button id="tfDedupAddSubmit" type="button" class="tf-btn bg-indigo-600" disabled>Thêm nick đã chọn</button></div>
        </section>`);
        const picker = byId('tfDedupAddPick');
        styleSelect('tfDedupAddPick', 'Chọn nhóm', true);
        const rows = byId('tfDedupAddRows');
        const submit = byId('tfDedupAddSubmit');
        const checked = () => [...rows.querySelectorAll('input[data-tf-dd-candidate]:checked')];
        picker.onchange = () => {
            const eligible = picker.value ? (snap.channels || []).filter((c) => c.group_id === picker.value && !existing.has(c.id)) : [];
            rows.innerHTML = eligible.length ? `<label class="flex items-center gap-2 p-2 text-sky-300"><input id="tfDedupSelectAll" type="checkbox" checked> Chọn tất cả</label>` + eligible.map((c) => `<label class="flex items-center gap-2 p-2 border-t border-slate-700 text-xs"><input type="checkbox" data-tf-dd-candidate value="${esc(c.id)}" checked><span class="text-amber-300">${esc(c.username || c.display_name || '')}</span><span>${esc(c.display_name || '')}</span></label>`).join('') : `<p class="p-2 text-slate-400">${picker.value ? 'Nhóm này không còn nick để thêm.' : 'Chọn nhóm để xem danh sách nick.'}</p>`;
            submit.disabled = !eligible.length;
        };
        rows.onchange = (e) => {
            const all = byId('tfDedupSelectAll');
            const candidates = [...rows.querySelectorAll('input[data-tf-dd-candidate]')];
            if (e.target === all) candidates.forEach((input) => { input.checked = all.checked; });
            const count = checked().length;
            all.checked = count === candidates.length;
            all.indeterminate = count > 0 && !all.checked;
            submit.disabled = count === 0;
        };
        byId('tfDedupAddCancel').onclick = closeDesktopModal;
        submit.onclick = async () => {
            const ids = checked().map((input) => input.value);
            if (!ids.length) return;
            const groupId = picker.value;
            picker.disabled = submit.disabled = true;
            syncStyledSelect(picker);
            try {
                const result = await apiCmd('auto_dedup_add_channels', { channel_ids: ids });
                dedupGroupId = groupId;
                byId('tfDedupWatchScroll').scrollTop = 0;
                if (byId('tfDedupAddSubmit') === submit) closeDesktopModal();
                toast(`Đã thêm ${result.added} nick.`, 'success');
                await refreshState(false);
            } catch (e) { toast(e.message, 'error'); }
            finally {
                picker.disabled = false;
                submit.disabled = !checked().length;
                if (byId('tfDedupAddPick') === picker) syncStyledSelect(picker);
            }
        };
        picker.onchange();
    }
    function renderDedupLogs(logs) {
        const box = byId('tfDedupLogBox');
        if (!box || byId('tfModalCheckResult').classList.contains('hidden')) return;
        const profileId = box.dataset.profileId;
        box.innerHTML = logs.filter((l) => !profileId || l.profile_id === profileId).map((l) => {
            const time = l.detected_at ? new Date(Number(l.detected_at)).toLocaleString('vi-VN') : '';
            const color = l.status === 'error' ? 'text-rose-400' : l.action === 'appeal' ? 'text-amber-300' : 'text-emerald-300';
            return `<div class="${color}"><span class="text-slate-400">[${esc(time)}]</span> <span class="text-sky-300">[${esc(l.channel || l.profile_id)}]</span> <b>${esc(l.action || '')}</b>: ${esc(l.desc || l.aweme_id || '')} ${esc(l.error || '')}</div>`;
        }).join('') || '<div class="text-slate-400">Chưa có nhật ký.</div>';
    }
    function openDedupLogs(profileId = '') {
        const ad = latestState?.snapshot?.auto_dedup || {};
        const row = (ad.watch_list || []).find((record) => record.profile_id === profileId);
        const title = row ? row.username || row.name : 'Toàn bộ hệ thống';
        showDesktopModal('max-w-3xl', `<section class="tf-dd-card text-white">
            <h3 class="text-sky-400 font-bold text-lg mb-3">📋 Nhật ký tự động — ${esc(title)}</h3>
            <div id="tfDedupLogBox" data-profile-id="${esc(profileId)}" class="max-h-[60vh] min-h-32 overflow-y-auto overscroll-contain custom-scrollbar font-mono text-xs bg-[#161c1a] p-3 rounded-lg space-y-1"></div>
            <div class="flex justify-end gap-2 mt-3">${profileId ? '' : '<button type="button" id="tfDedupClearLogs" class="tf-btn tf-dd-remove">Xoá nhật ký</button>'}<button id="tfDedupCloseLogs" type="button" class="tf-btn bg-slate-700">Đóng</button></div>
        </section>`);
        byId('tfDedupCloseLogs').onclick = closeDesktopModal;
        const clear = byId('tfDedupClearLogs');
        if (clear) clear.onclick = () => {
            if (confirm('Xoá toàn bộ nhật ký Tự động quản lý?')) apiCmd('auto_dedup_clear_logs').then(() => refreshState(false)).catch((e) => toast(e.message, 'error'));
        };
        renderDedupLogs(ad.logs || []);
    }
    byId('tfDedupGroupBtn')?.addEventListener('click', openDedupGroupMenu);
    byId('tfDedupAddGroup')?.addEventListener('click', openDedupAddDialog);
    byId('tfDedupShowLogs')?.addEventListener('click', () => openDedupLogs());
    byId('tfDedupRemoveAll')?.addEventListener('click', () => {
        const count = (latestState?.snapshot?.auto_dedup?.watch_list || []).length;
        if (count && confirm(`Gỡ toàn bộ ${count} nick khỏi danh sách Tự động quản lý?`)) {
            apiCmd('auto_dedup_remove_channel', { clear_all: true }).then(() => refreshState(false)).catch((e) => toast(e.message, 'error'));
        }
    });
    const dedupWatchTable = byId('tfDedupWatchScroll')?.querySelector('table');
    if (dedupWatchTable) new ResizeObserver(fitDedupWatchTable).observe(dedupWatchTable);
    byId('tfDedupRunAll')?.addEventListener('click', async () => {
        try {
            const r = await apiCmd('auto_dedup_run_now', {});
            toast(`Đang quét ${r.started} kênh trong Tự động quản lý…`, r.started > 0 ? 'info' : 'warn');
            refreshState(false);
        } catch (e) { toast(e.message, 'error'); }
    });

    byId('tfAutoRefreshFrames')?.addEventListener('click', () => apiCmd('get_frames').then(() => refreshState(true)));
    byId('tfAutoStopAll')?.addEventListener('click', () => apiCmd('stop_all').then(() => { toast('Đã dừng tất cả.', 'warn'); refreshState(true); }));
    byId('tfAutoLogFilter')?.addEventListener('change', (e) => { logChannelFilter = e.target.value; renderAll(); });
    byId('tfAutoClearLogs')?.addEventListener('click', () => apiCmd('clear_logs').then(() => refreshState(false)));

    // Tab 6 Calendar Scheduler
    styleSelect('tfSchTargetType', 'Phạm vi');
    styleSelect('tfSchGroup', 'Chọn nhóm', true);
    styleSelect('tfSchChannel', 'Chọn kênh');
    styleSelect('tfSchMode', 'Lặp lại');
    byId('tfSchTargetType')?.addEventListener('change', (e) => {
        const isCh = e.target.value === 'channel';
        byId('tfSchGrpWrap')?.classList.toggle('hidden', isCh);
        byId('tfSchChWrap')?.classList.toggle('hidden', !isCh);
    });
    byId('tfSchMode')?.addEventListener('change', (e) => {
        const m = e.target.value;
        byId('tfSchDateWrap')?.classList.toggle('hidden', m !== 'once');
        byId('tfSchWeekWrap')?.classList.toggle('hidden', m !== 'weekly');
    });
    byId('tfSchAddBtn')?.addEventListener('click', async () => {
        const mode = byId('tfSchMode')?.value || 'daily';
        const weekdays = Array.from(document.querySelectorAll('.tf-sch-wd:checked')).map((x) => Number(x.value));
        const timeVal = byId('tfSchTime')?.value || '09:00';
        try {
            await apiCmd('schedule_save', {
                name: byId('tfSchName')?.value.trim() || `Lịch đăng ${timeVal}`,
                target_type: byId('tfSchTargetType')?.value || 'group',
                group_id: byId('tfSchGroup')?.value || 'all',
                channel_id: byId('tfSchChannel')?.value || '',
                mode,
                date: byId('tfSchDate')?.value || new Date().toISOString().slice(0, 10),
                weekdays: weekdays.length ? weekdays : [1, 2, 3, 4, 5, 6, 7],
                time_hhmm: timeVal,
                enabled: true,
                render_before_upload: Boolean(byId('tfSchRender')?.checked),
            });
            if (byId('tfSchName')) byId('tfSchName').value = '';
            toast(`Đã tạo lịch hẹn giờ đăng lúc ${timeVal}!`, 'success');
            refreshState(false);
        } catch (e) { toast(e.message, 'error'); }
    });
    byId('tfCalRunRemaining')?.addEventListener('click', () => {
        const rem = (latestState?.snapshot?.channels || []).filter((c) => c.pending_videos > 0
            && (c.upload_folder_all || Number(c.uploaded_today || 0) < Number(c.daily_upload_limit || 3))).map((c) => c.id);
        runStartChannels(rem);
    });
    byId('tfCalStopAll')?.addEventListener('click', () => apiCmd('stop_all').then(() => { toast('Đã dừng tất cả.', 'warn'); refreshState(false); }));

    // Tab 7 Settings (6 Sub-Tabs) & Preset Editor
    document.querySelectorAll('[data-tf-settab]').forEach((b) => {
        b.onclick = () => switchSettingsSubTab(b.getAttribute('data-tf-settab'));
    });
    byId('tfSetDlPick')?.addEventListener('click', () => apiCmd('pick_folder', { initial_dir: byId('tfSetDlDir').value }, 120).then((r) => { if (r?.path) byId('tfSetDlDir').value = r.path; }));
    byId('tfSetDlOpen')?.addEventListener('click', () => apiCmd('open_directory', { path: byId('tfSetDlDir').value }).catch((e) => toast(e.message, 'error')));
    byId('tfSetRenderPick')?.addEventListener('click', () => apiCmd('pick_folder', { initial_dir: byId('tfSetRenderDir').value }, 120).then((r) => { if (r?.path) byId('tfSetRenderDir').value = r.path; }));
    byId('tfSetRenderOpen')?.addEventListener('click', () => apiCmd('open_directory', { path: byId('tfSetRenderDir').value }).catch((e) => toast(e.message, 'error')));
    byId('tfSetBackupPick')?.addEventListener('click', () => apiCmd('pick_folder', { initial_dir: byId('tfSetBackupDir').value }, 120).then((r) => { if (r?.path) byId('tfSetBackupDir').value = r.path; }));

    byId('tfSetSaveBtn')?.addEventListener('click', () => apiCmd('save_youtube_settings', {
        youtube_download_directory: byId('tfSetDlDir')?.value.trim() || '',
        youtube_render_directory: byId('tfSetRenderDir')?.value.trim() || '',
        youtube_api_keys: byId('tfSetYtKeys')?.value.trim() || '',
        youtube_telegram_bot_token: byId('tfSetTgToken')?.value.trim() || '',
        youtube_telegram_chat_id: byId('tfSetTgChat')?.value.trim() || '',
        download_use_profile_proxy: Boolean(byId('tfSetDlProfileProxy')?.checked),
        upload_bypass_hosts: byId('tfSetBypassHosts')?.value.trim() || '',
        ytextract_proxy_enabled: Boolean(byId('tfSetYtProxyEnabled')?.checked),
        ytextract_proxy_list: byId('tfSetYtProxyList')?.value.trim() || '',
        pia_username: byId('tfSetPiaUser')?.value.trim() || '',
        pia_password: byId('tfSetPiaPass')?.value.trim() || '',
        auto_backup_enabled: Boolean(byId('tfSetBackupEnabled')?.checked),
        auto_backup_time: byId('tfSetBackupTime')?.value.trim() || '03:00',
        auto_backup_keep_days: Number(byId('tfSetBackupKeep')?.value || 7),
        auto_backup_dir: byId('tfSetBackupDir')?.value.trim() || '',
    }).then(() => toast('Đã lưu toàn bộ cài đặt hệ thống!', 'success')).catch((e) => toast(e.message, 'error')));

    byId('tfSetPiaFetchBtn')?.addEventListener('click', async () => {
        const btn = byId('tfSetPiaFetchBtn');
        btn.disabled = true;
        btn.textContent = '⏳ Đang lấy SOCKS5…';
        try {
            const r = await apiCmd('pia_quick_fetch', {
                username: byId('tfSetPiaUser')?.value.trim() || '',
                password: byId('tfSetPiaPass')?.value.trim() || '',
                count: Number(byId('tfSetPiaCount')?.value || 4),
                append_to_yt_proxies: true,
            }, 95);
            if (r.ytextract_proxy_list && byId('tfSetYtProxyList')) {
                byId('tfSetYtProxyList').value = r.ytextract_proxy_list;
            }
            toast(r.message || (r.success ? 'Lấy SOCKS5 thành công!' : 'Không lấy được SOCKS5'), r.success ? 'success' : 'warn');
            refreshState(false);
        } catch (e) {
            toast(e.message, 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = '⚡ Lấy SOCKS5 Nhanh';
        }
    });
    byId('tfSetTestProxiesBtn')?.addEventListener('click', async () => {
        const txt = byId('tfSetYtProxyList')?.value || '';
        if (!txt.trim()) return toast('Danh sách proxy đang trống.', 'warn');
        byId('tfSetProxyStats').textContent = 'Đang test…';
        try {
            const r = await apiCmd('test_yt_proxies', { proxy_list: txt }, 60);
            byId('tfSetProxyStats').textContent = `${r.valid}/${r.tested} hợp lệ`;
            toast(`Test proxy xong: ${r.valid}/${r.tested} sống.`, r.valid > 0 ? 'success' : 'warn');
        } catch (e) { byId('tfSetProxyStats').textContent = 'Lỗi test'; toast(e.message, 'error'); }
    });
    byId('tfSetBackupNowBtn')?.addEventListener('click', async () => {
        byId('tfSetBackupStatus').textContent = 'Đang nén backup…';
        try {
            const r = await apiCmd('backup_now', { backup_dir: byId('tfSetBackupDir')?.value.trim() || '' }, 90);
            byId('tfSetBackupStatus').textContent = `✅ Xong: ${r.path} (${r.files} file, ${r.size_mb} MB)`;
            toast(`Backup xong (${r.size_mb} MB)!`, 'success');
        } catch (e) { byId('tfSetBackupStatus').textContent = 'Lỗi: ' + e.message; toast(e.message, 'error'); }
    });
    byId('tfSetCheckAppUpd')?.addEventListener('click', async () => {
        try {
            const r = await apiCmd('check_updates');
            byId('tfSetAppUpdStatus').textContent = r.up_to_date ? `✅ Đang dùng phiên bản mới nhất (v${r.current_version})` : `🆕 Có bản mới v${r.latest_version}!`;
            toast(byId('tfSetAppUpdStatus').textContent, 'info');
        } catch (e) { toast(e.message, 'error'); }
    });
    byId('tfSetCheckFpBtn')?.addEventListener('click', async () => {
        try {
            if (isClientChromium(latestState?.snapshot)) {
                await refreshState(false);
                const snap = latestState?.snapshot;
                renderChromiumBadge(snap);
                toast(`Bản dành cho máy khách: Fingerprint Chromium v${clientChromiumVersion} kèm ChromeDriver.`, 'info');
                return;
            }
            const r = await withOverlay('Đang kiểm tra bản nhân Fingerprint Chromium...', 'GitHub Releases', () => apiCmd('check_fp_browser', {}, 30));
            if (r.is_newer) {
                toast(`🆕 Có bản Fingerprint Chromium mới: v${r.latest_version} (${r.size_mb} MB). Bấm "Cập nhật ngay" để tải ngầm!`, 'info');
            } else {
                toast(`✅ Đang dùng nhân Fingerprint Chromium v${r.current_version} mới nhất!`, 'success');
            }
        } catch (e) { toast(e.message, 'error'); }
    });
    byId('tfSetUpdateFpBtn')?.addEventListener('click', async () => {
        try {
            await apiCmd('install_component', { component_id: 'chromium' });
            toast('Đang kiểm tra & tải cập nhật nhân Fingerprint Chromium ngầm…', 'info');
            refreshState(false);
        } catch (e) { toast(e.message, 'error'); }
    });
    byId('tfMaintCleanCache')?.addEventListener('click', async () => {
        try {
            const r = await apiCmd('maintenance_clean_cache', {}, 60);
            toast(`Đã dọn Cache Profile: xóa ${r.removed} file (${r.freed_mb} MB).`, 'success');
        } catch (e) { toast(e.message, 'error'); }
    });
    byId('tfMaintCleanTemp')?.addEventListener('click', async () => {
        try {
            const r = await apiCmd('maintenance_clean_temp', {}, 60);
            toast(`Đã dọn Thư Mục Tạm: xóa ${r.removed} file (${r.freed_mb} MB).`, 'success');
        } catch (e) { toast(e.message, 'error'); }
    });
    byId('tfMaintOpenLogs')?.addEventListener('click', () => apiCmd('open_logs_dir').then(() => toast('Đã mở thư mục Logs trên máy chủ.', 'success')).catch((e) => toast(e.message, 'error')));
    byId('tfSetAutostart')?.addEventListener('change', (e) => apiCmd('set_autostart', { enabled: e.target.checked }).then((r) => toast(`Tự chạy cùng Windows: ${r.autostart_enabled ? 'BẬT' : 'TẮT'}`, 'success')).catch((err) => toast(err.message, 'error')));

    byId('tfPresetSelect')?.addEventListener('change', (e) => loadPreset(e.target.value));
    byId('tfPresetNew')?.addEventListener('click', () => {
        const n = prompt('Tên Preset mới:');
        if (!n?.trim()) return;
        activePresetName = n.trim();
        activePresetData = { render_mode: 'GPU Max (Hybrid)', quality: '1080p FHD', fps: 30, bitrate: 6, speed: 1.0, volume: 1.0, scale_pct_val: 110, part_prefix: 'Part', text_language: 'Tiếng Anh' };
        byId('tfPName').value = activePresetName;
        byId('tfPresetJson').value = JSON.stringify(activePresetData, null, 4);
    });
    byId('tfPresetToggleJson')?.addEventListener('click', () => {
        presetJsonMode = !presetJsonMode;
        byId('tfPresetForm').classList.toggle('hidden', presetJsonMode);
        byId('tfPresetJson').classList.toggle('hidden', !presetJsonMode);
    });
    byId('tfPresetSave')?.addEventListener('click', async () => {
        const name = byId('tfPName').value.trim();
        if (!name) return toast('Nhập tên preset.', 'warn');
        try {
            const data = presetJsonMode ? JSON.parse(byId('tfPresetJson').value) : Object.assign({}, activePresetData || {}, {
                render_mode: byId('tfPRenderMode').value, quality: byId('tfPQuality').value,
                fps: Number(byId('tfPFps').value || 30), bitrate: Number(byId('tfPBitrate').value || 6),
                speed: Number(byId('tfPSpeed').value || 1), volume: Number(byId('tfPVolume').value || 1),
                cut_start: Number(byId('tfPCutStart').value || 0), cut_end: Number(byId('tfPCutEnd').value || 0),
                scale_pct_val: Number(byId('tfPScalePct').value || 100), part_prefix: byId('tfPPartPrefix').value || 'Part',
                text_language: byId('tfPLang').value || 'Tiếng Anh', video_to_bg: byId('tfPVideoToBg').checked,
                cut_highlight: byId('tfPCutHighlight').checked, save_source_name_txt: byId('tfPSaveTxt').checked,
            });
            await apiCmd('save_preset', { name, data });
            activePresetName = name; activePresetData = data;
            toast(`Đã lưu preset "${name}"!`, 'success');
            refreshState(false);
        } catch (e) { toast(e.message, 'error'); }
    });
    byId('tfPresetDel')?.addEventListener('click', async () => {
        if (!activePresetName || !confirm(`Xóa preset "${activePresetName}"?`)) return;
        await apiCmd('delete_preset', { name: activePresetName });
        activePresetName = ''; activePresetData = null;
        toast('Đã xóa preset.', 'success');
        refreshState(false);
    });
    byId('tfPresetTestRender')?.addEventListener('click', () => {
        const name = byId('tfPName').value.trim() || activePresetName;
        if (!name) return toast('Chọn 1 preset trước.', 'warn');
        openDirBrowser('', true, async (vp) => {
            await apiCmd('test_render', { video_path: vp, preset_name: name });
            toast(`Đang render thử bằng preset "${name}"…`, 'success');
            switchLeftNav('auto_dedup');
        });
    });

    // ── 1:1 Desktop "TikFlow - Bảng theo dõi & trình duyệt nhúng" Modal ──
    let monitorModalOpen = false;
    let monitorLoginIds = [];
    let monitorUploadIds = null;
    let monitorLastLoginChannelId = '';
    let monitorLiveTimer = null;
    let monitorSelectedChannelId = '';
    let monitorFilterText = '';
    let monitorLastAutoOpenSeq = null;
    let monitorLastLogSig = '';
    let monitorLastCardsSig = '';
    let monitorLastTabsSig = '';
    let monitorLastFrameKey = '';
    let monitorSingleView = false;
    let monitorCardFocus = null;
    let monitorStopPending = false;

    function showMonitorBrowserFeedback(message, error = false) {
        const el = byId('tfMonBrowserFeedback');
        if (!el) return;
        clearTimeout(el.hideTimer);
        el.textContent = message;
        el.classList.toggle('text-rose-200', error);
        el.classList.toggle('hidden', !message);
        if (message) el.hideTimer = setTimeout(() => el.classList.add('hidden'), 7000);
    }

    function monitorUploadConfirmed(rt) {
        const total = Number(rt.total_videos || 0);
        return rt.status === 'done' || Boolean(rt.finalizing_upload) || (
            total > 0 && Number(rt.uploaded_count || 0) >= total
            && (rt.finalizing_upload === undefined || rt.progress === 100)
        );
    }

    const localMonitorAgentUrl = 'http://127.0.0.1:19988';
    let localMonitorHealth;
    let localMonitorHealthAt = 0;

    async function getLocalMonitorUrl(channelId, { manual = false } = {}) {
        const agentId = latestState?.selected_agent_id || selectedAgentId || latestState?.snapshot?.machine?.agent_id;
        if (!agentId) return '';
        if (!localMonitorHealth || manual || Date.now() - localMonitorHealthAt > 10000) {
            localMonitorHealthAt = Date.now();
            localMonitorHealth = fetch(`${localMonitorAgentUrl}/health`, {
                signal: AbortSignal.timeout(manual ? 30000 : 1800),
                cache: 'no-store',
            }).then((response) => response.ok ? response.json() : null).catch(() => null);
        }
        const health = await localMonitorHealth;
        if (health?.service !== 'tikflow-web-agent' || health.agent_id !== agentId) return '';
        const grant = await apiCmd('local_preview_ticket', { channel_id: channelId }, 3, agentId);
        if (!grant?.ticket) return '';
        const query = new URLSearchParams({ channel: channelId, ticket: grant.ticket, expires: grant.expires });
        return `${localMonitorAgentUrl}/api/preview?${query}`;
    }

    async function preferLocalMonitorStream(img, channelId, relayUrl, isCurrent, { manual = false, onResult } = {}) {
        let localUrl;
        try {
            localUrl = await getLocalMonitorUrl(channelId, { manual });
        } catch (_) {
            localUrl = '';
        }
        if (!isCurrent() || img.src !== new URL(relayUrl, location.href).href) return;
        if (!localUrl) {
            onResult?.(false);
            return;
        }
        const cleanup = () => {
            clearTimeout(timer);
            img.removeEventListener('load', connected);
            img.removeEventListener('error', fallback);
        };
        const fallback = () => {
            cleanup();
            if (!isCurrent() || img.src !== localUrl) return;
            img.removeAttribute('crossorigin');
            img.src = relayUrl;
            onResult?.(false);
        };
        const connected = () => {
            if (!isCurrent() || img.src !== localUrl) {
                cleanup();
                return;
            }
            clearTimeout(timer);
            img.removeEventListener('load', connected);
            onResult?.(true);
        };
        const timer = setTimeout(fallback, 3500);
        img.addEventListener('load', connected);
        img.addEventListener('error', fallback, { once: true });
        img.crossOrigin = 'anonymous';
        img.src = localUrl;
    }

    function tryLocalMonitorStream(img, channelId, streamKey, relayUrl, manual = false) {
        const directButton = byId('tfMonLocalPreviewBtn');
        const isCurrent = () => monitorLastFrameKey === streamKey && img.isConnected;
        if (manual) {
            directButton.disabled = true;
            directButton.textContent = 'Đang kết nối…';
        }
        return preferLocalMonitorStream(img, channelId, relayUrl, isCurrent, {
            manual,
            onResult: (direct) => {
                directButton.disabled = direct;
                directButton.textContent = direct ? 'Trực tiếp từ máy' : 'Xem trực tiếp';
                if (manual) showMonitorBrowserFeedback(direct
                    ? 'Đang xem trực tiếp từ Orbita 146 trên máy này.'
                    : 'Chưa kết nối được luồng trực tiếp. Đang dùng luồng web.', !direct);
            },
        });
    }
    let monitorLastViewportSig = '';
    let monitorLogPinnedBottom = true;
    let monitorLogIgnoreScroll = false;

    function getMonitorViewportDims() {
        const vp = byId('tfMonViewport');
        if (!vp) return { viewport_w: 1440, viewport_h: 810 };
        const w = Math.round(vp.clientWidth || 0);
        const h = Math.round(vp.clientHeight || 0);
        if (w < 320 || h < 200) return { viewport_w: 1440, viewport_h: 810 };
        return { viewport_w: w, viewport_h: h };
    }

    function syncMonitorViewportToAgent(force = false) {
        const { viewport_w, viewport_h } = getMonitorViewportDims();
        const sig = `${Math.round(viewport_w / 16)}x${Math.round(viewport_h / 16)}`;
        if (!force && sig === monitorLastViewportSig) return;
        monitorLastViewportSig = sig;
        apiCmd('monitor_open', {
            group_id: (latestState?.snapshot?.groups || []).find(group => group.id === selectedGroupId)?.id || '',
            selected_channel_id: monitorSelectedChannelId || '',
            viewport_w,
            viewport_h,
        }).catch(() => {});
    }

    function ensureUploadMonitorModal() {
        let el = byId('tfModalUploadMonitor');
        if (el) return el;
        el = document.createElement('div');
        el.id = 'tfModalUploadMonitor';
        // No backdrop-blur (causes heavy GPU repaint lag on large modals)
        el.className = 'hidden fixed inset-0 z-[150] bg-black/75 flex items-center justify-center p-2';
        el.innerHTML = `
            <div id="tfMonDialogBox" class="h-[96vh] rounded-lg border border-[#0284c7] shadow-2xl flex flex-col overflow-hidden text-white select-none" style="width:min(97vw,calc(348px + (96vh - 253px) * 1.7778));min-width:1080px;background:linear-gradient(135deg,#16345a 0%,#303969 52%,#4d305a 100%);font-family:'Segoe UI',system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased;">
                <!-- Window Title Bar -->
                <div class="px-3 py-1 bg-[#112442] border-b border-[#0284c7]/60 flex items-center justify-between gap-2 shrink-0">
                    <div class="flex items-center gap-2 text-[11.5px] font-bold text-white">
                        <span class="inline-flex items-center justify-center w-4 h-4 rounded bg-gradient-to-br from-sky-400 to-indigo-600 text-[10px] font-black text-white">T</span>
                        <span>TikFlow - Bảng theo dõi &amp; trình duyệt nhúng</span>
                    </div>
                    <button type="button" id="tfMonTopX" class="w-6 h-5 rounded hover:bg-[#dc2626] text-slate-200 hover:text-white flex items-center justify-center text-xs font-bold">✕</button>
                </div>

                <!-- Inner Desktop Canvas (8px padding + 6px gap like UploadMonitorDialog) -->
                <div class="flex-1 flex flex-col gap-1.5 p-2 min-h-0 overflow-hidden">
                    <!-- Top Bar (#uploadMonitorTop) -->
                    <div class="px-3 py-1.5 rounded-[6px] border-[1.5px] border-[#0284c7] flex flex-wrap items-center justify-between gap-2 shrink-0" style="background:linear-gradient(90deg,#1d4671 0%,#2c3d75 52%,#4b3068 100%);">
                        <div class="flex items-center gap-2.5 flex-wrap">
                            <span class="text-xs font-bold text-white">Queue: <span id="tfMonQueueLabel" style="color:#22c55e;">Dự án mặc định</span></span>
                            <button type="button" id="tfMonClearQueueBtn" class="px-3 h-[26px] rounded-[4px] text-[11px] font-bold text-white hover:brightness-110" style="background:#c2410c;border:1.5px solid #ea580c;">CLEAR Hàng chờ</button>
                            <span class="text-xs font-bold ml-0.5" style="color:#a3e635;">Màn hình theo dõi</span>
                            <input id="tfMonFilterInput" type="text" placeholder="Nhập tiêu đề video để lọc..." class="px-2 h-[26px] rounded-[4px] text-[11px] font-semibold text-[#e2e8f0] placeholder-slate-400 w-48 outline-none select-text" style="border:1px solid #00a8ff;background:rgba(19,42,66,0.85);" />
                        </div>
                        <button type="button" id="tfMonCloseBtn" class="px-3.5 h-[26px] rounded-[4px] text-[11px] font-bold text-white hover:brightness-110" style="background:#dc2626;border:1px solid #ef4444;">Đóng</button>
                    </div>

                    <!-- Main Split Body: Left Full-Height Sidebar + Right (Browser + Bottom Panel) -->
                    <div class="flex-1 flex gap-1.5 min-h-0 overflow-hidden">
                        <!-- Left Sidebar (#uploadMonitorSidebar) -->
                        <div class="w-[320px] shrink-0 rounded-[6px] border-[1.5px] border-[#0284c7] flex flex-col min-h-0 p-1.5 gap-1.5" style="background:linear-gradient(180deg,#234a78 0%,#303969 48%,#432d70 100%);">
                            <button type="button" id="tfMonGroupBtn" class="w-full rounded-[6px] border border-[#00a8ff] px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:brightness-110" style="background:rgba(16,36,64,0.75);">
                                <div class="min-w-0 flex-1 text-center">
                                    <div id="tfMonGroupTitle" class="text-[12px] font-bold text-white flex items-center justify-center gap-1.5 truncate">Nhóm đang chạy: Mỹ - 0 kênh</div>
                                    <div id="tfMonGroupSub" class="text-[10.5px] text-sky-200/90 truncate mt-0.5">PIA / Proxy: Proxy riêng theo kênh</div>
                                </div>
                                <i class="fa-solid fa-chevron-down text-sky-300 text-[10px] shrink-0"></i>
                            </button>
                            <div id="tfMonChannelList" class="flex-1 overflow-y-auto custom-scrollbar space-y-1.5 pr-0.5"></div>
                            <div id="tfMonSidebarSummary" class="px-3 py-1.5 rounded-[6px] text-center text-[11px] font-bold text-white shrink-0" style="background:rgba(16,36,64,0.85);border:1px solid rgba(2,132,199,0.45);">Tổng: 0 kênh</div>
                        </div>

                        <!-- Right Column: Browser Panel (top) + Bottom Panel (bottom) -->
                        <div class="flex-1 flex flex-col gap-1.5 min-w-0 min-h-0">
                            <!-- Browser Panel (#uploadMonitorBrowserPanel) -->
                            <div class="flex-1 flex flex-col min-h-0 rounded-[6px] border-[1.5px] border-[#0284c7] overflow-hidden" style="background:#142844;">
                                <div id="tfMonSingleHeader" class="px-3 py-1.5 border-b border-[#0284c7]/70 flex items-center justify-between gap-2 shrink-0" style="background:rgba(15,36,62,0.95);">
                                    <div class="flex items-center gap-2 min-w-0 flex-1 overflow-x-auto">
                                        <span class="text-xs shrink-0">🌐</span>
                                        <div id="tfMonTabPills" class="flex items-center gap-1.5 shrink-0">
                                            <span class="text-[12px] font-semibold text-[#38bdf8]">[Tab 1] ·</span>
                                        </div>
                                        <span id="tfMonSlotTitle" class="text-[12px] font-semibold text-[#ffd400] shrink-0">Đang chờ</span>
                                        <span id="tfMonProxyFlag" class="inline-flex items-center shrink-0"></span>
                                        <span id="tfMonProxyText" class="text-[11.5px] font-medium truncate" style="color:#7fffd4;"></span>
                                    </div>
                                    <div class="flex items-center gap-2 shrink-0">
                                        <button type="button" id="tfMonGridBtn" class="hidden px-2 py-0.5 rounded border border-sky-600 text-[10.5px] font-semibold text-sky-100 hover:bg-sky-700">Xem tất cả</button>
                                        <button type="button" id="tfMonLocalPreviewBtn" class="hidden px-2 py-0.5 rounded border border-sky-600 text-[10.5px] font-semibold text-sky-100" title="Nhận hình trực tiếp từ HT Browser khi agent chạy trên máy này">Xem trực tiếp</button>
                                        <button type="button" id="tfMonShowNativeBtn" class="px-2 py-0.5 rounded text-[10.5px] font-semibold text-sky-100 hover:bg-[#0284c7]" style="background:rgba(19,42,66,0.9);border:1px solid rgba(0,168,255,0.6);" title="Hiện cửa sổ Chrome thật trên máy chủ để thao tác tay nếu cần">👁 Hiện Chrome</button>
                                        <span id="tfMonLiveBadge" class="inline-flex items-center gap-1.5 text-[12px] font-semibold" style="color:#22c55e;">
                                            <span class="w-2 h-2 rounded-full bg-[#22c55e]"></span>Live Browser
                                        </span>
                                    </div>
                                </div>
                                <div id="tfMonViewport" class="flex-1 relative flex items-center justify-center overflow-hidden" style="background:#142844;">
                                    <div id="tfMonBrowserFeedback" role="status" class="hidden absolute top-2 right-2 z-10 max-w-[320px] pointer-events-none rounded-md border border-sky-600 bg-slate-950/95 px-3 py-2 text-xs shadow-lg"></div>
                                    <div id="tfMonPlaceholder" class="text-center space-y-1.5 px-4">
                                        <div id="tfMonPlaceholderText" class="text-xs font-semibold text-slate-200">Đang chờ trình duyệt...</div>
                                        <div id="tfMonPlaceholderSub" class="text-[11px] text-slate-300/80">Orbita 146 sẽ hiện ở đây khi chạy upload từ folder.</div>
                                    </div>
                                    <div id="tfMonGrid" class="hidden absolute inset-0 z-[5] grid grid-cols-2 grid-rows-2 gap-2 p-2 bg-[#142844]"></div>
                                    <img id="tfMonLiveImg" class="hidden w-full h-full object-contain cursor-pointer" draggable="false" alt="Live HT Browser" />
                                </div>
                            </div>

                            <!-- Bottom Panel (#uploadMonitorBottomPanel) — Symmetric 1fr | auto (dead-center!) | 1fr -->
                            <div class="h-[114px] shrink-0 px-3 py-1.5 rounded-[6px] border-[1.5px] border-[#0284c7]" style="display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:12px;background:linear-gradient(135deg,#1b405d 0%,#303969 52%,#4d305a 100%);">
                                <!-- Left Controls -->
                                <div class="min-w-0 space-y-1 text-[11px]">
                                    <label class="inline-flex items-center gap-1.5 cursor-pointer text-white font-semibold">
                                        <input id="tfMonChkDeleteAfter" type="checkbox" class="accent-[#22c55e]" />
                                        <span class="truncate" title="Xóa file video trên PC sau khi đăng thành công">Xóa video sau khi đăng</span>
                                    </label>
                                    <div class="flex items-center gap-2.5 flex-wrap text-white font-semibold">
                                        <span id="tfMonCountText">Đang có <span style="color:#ffd400;">0</span> kênh</span>
                                        <span class="inline-flex items-center gap-1">
                                            <span class="w-3 h-3 rounded-[2px] inline-block" style="background:#22c55e;"></span>Đưa vào màn hình
                                        </span>
                                        <label class="inline-flex items-center gap-1 cursor-pointer">
                                            <input id="tfMonChkAutoCache" type="checkbox" class="accent-[#06b6d4]" />
                                            <span>Auto dọn cache</span>
                                        </label>
                                    </div>
                                    <div class="flex items-center gap-1.5 flex-wrap pt-0.5">
                                        <button type="button" id="tfMonBtnStartAll" class="px-2.5 py-0.5 rounded-[5px] font-semibold text-[11px] hover:brightness-110" style="border:1.5px solid #22c55e;color:#4ade80;background:rgba(34,197,94,0.22);">▶ Bắt đầu</button>
                                        <button type="button" id="tfMonBtnStopAll" disabled class="px-2.5 py-0.5 rounded-[5px] font-semibold text-[11px]" style="border:1.5px solid #ef4444;color:#fca5a5;background:rgba(239,68,68,0.22);">■ Dừng</button>
                                        <label class="inline-flex items-center gap-1 text-white font-semibold ml-0.5">Luồng:
                                            <select id="tfMonSelParallel" class="px-1.5 h-[24px] rounded-[4px] text-white text-[11px] font-semibold" style="background:rgba(19,42,66,0.85);border:1px solid #00a8ff;">
                                                <option value="1">1</option><option value="2">2</option><option value="3">3</option><option value="4">4</option>
                                            </select>
                                        </label>
                                        <label class="inline-flex items-center gap-1 text-white font-semibold">delay:
                                            <select id="tfMonSelDelay" class="px-1.5 h-[24px] rounded-[4px] text-white text-[11px] font-semibold" style="background:rgba(19,42,66,0.85);border:1px solid #00a8ff;">
                                                <option value="1">1s</option><option value="2">2s</option><option value="3">3s</option><option value="5">5s</option><option value="10">10s</option>
                                            </select>
                                        </label>
                                    </div>
                                </div>

                                <!-- Center Stats Box (#uploadMonitorGroupSummary) — Centered Dead-Middle! -->
                                <div class="justify-self-center">
                                    <div class="rounded-[8px] px-3.5 py-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11.5px] font-semibold whitespace-nowrap" style="background:linear-gradient(90deg,#173f68 0%,#293f78 55%,#3e316c 100%);border:1px solid #668df0;">
                                        <div style="color:#ffe27a;">📊 Tổng: <span id="tfMonStatTotal">0</span> tài khoản</div>
                                        <div style="color:#7fffe3;">✅ Đang chạy: <span id="tfMonStatRun">0</span></div>
                                        <div style="color:#ff9aaa;">⚠️ Lỗi: <span id="tfMonStatErr">0</span></div>
                                        <div style="color:#b9dcff;">⏳ Đang chờ: <span id="tfMonStatWait">0</span></div>
                                    </div>
                                </div>

                                <!-- Right Log Box -->
                                <div class="min-w-0">
                                    <div id="tfMonLogBox" class="h-[96px] rounded-[6px] px-2 py-1 text-[10.5px] leading-[1.35] overflow-y-auto custom-scrollbar select-text" style="background:rgba(20,38,68,0.65);border:1px solid rgba(2,132,199,0.5);font-family:'Segoe UI',sans-serif;"></div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(el);

        // Sticky-bottom scroll listener for log box (default pinned at bottom; scrolling up releases pin cleanly!)
        const logBoxEl = byId('tfMonLogBox');
        logBoxEl.addEventListener('scroll', () => {
            if (monitorLogIgnoreScroll) return;
            const distBottom = logBoxEl.scrollHeight - logBoxEl.scrollTop - logBoxEl.clientHeight;
            monitorLogPinnedBottom = distBottom <= 20;
        }, { passive: true });

        // Re-sync Chrome viewport ratio if user resizes browser window
        let resizeTimer = null;
        window.addEventListener('resize', () => {
            if (!monitorModalOpen) return;
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => syncMonitorViewportToAgent(false), 300);
        });

        // Wire static controls once
        byId('tfMonTopX').onclick = closeUploadMonitorModal;
        byId('tfMonCloseBtn').onclick = closeUploadMonitorModal;
        byId('tfMonFilterInput').oninput = (e) => {
            monitorFilterText = String(e.target.value || '').trim().toLowerCase();
            monitorLastCardsSig = '';
            if (latestState?.snapshot) renderUploadMonitorModal(latestState.snapshot);
        };
        byId('tfMonClearQueueBtn').onclick = async () => {
            try {
                await apiCmd('monitor_clear_queue');
                toast('Đã CLEAR hàng chờ.', 'info');
                monitorLastCardsSig = '';
                refreshState(true);
            } catch (e) { toast(e.message, 'error'); }
        };
        byId('tfMonBtnStartAll').onclick = async () => {
            const snap = latestState?.snapshot || {};
            const ids = getMonitorChannelIds(snap);
            if (!ids.length) return toast('Chưa có kênh nào trong bảng theo dõi.', 'warn');
            await runStartChannels(ids, undefined, { fromMonitor: true });
        };
        byId('tfMonBtnStopAll').onclick = async () => {
            const button = byId('tfMonBtnStopAll');
            if (button.disabled || monitorStopPending) return;
            monitorStopPending = true;
            button.disabled = true;
            button.textContent = '■ Đang dừng…';
            try {
                const login = monitorLoginIds.length > 0;
                await apiCmd(login ? 'stop_auto_login' : 'stop_all');
                toast(login ? 'Đã gửi lệnh dừng Auto Login.' : 'Đã gửi lệnh dừng tất cả luồng upload.', 'info');
                await refreshState(true);
            } catch (e) { toast(e.message, 'error'); }
            finally {
                monitorStopPending = false;
                if (latestState?.snapshot) renderUploadMonitorModal(latestState.snapshot);
            }
        };
        byId('tfMonGridBtn').onclick = () => {
            monitorSingleView = false;
            if (latestState?.snapshot) renderUploadMonitorModal(latestState.snapshot);
        };
        byId('tfMonChkDeleteAfter').onchange = (e) => saveUploadCheckbox('delete_after_upload', e.target.checked);
        byId('tfMonChkAutoCache').onchange = (e) => saveUploadCheckbox('cleanup_cache_after_finish', e.target.checked);
        byId('tfMonSelParallel').onchange = (e) => {
            apiCmd('update_run_settings', { parallel_profiles: Number(e.target.value || 1) }).then(() => refreshState(false)).catch(() => {});
        };
        byId('tfMonSelDelay').onchange = (e) => {
            apiCmd('update_run_settings', { upload_delay_seconds: Number(e.target.value || 1) }).then(() => refreshState(false)).catch(() => {});
        };
        byId('tfMonShowNativeBtn').onclick = async (event) => {
            const button = event.currentTarget;
            const channelId = monitorSelectedChannelId;
            if (!channelId) return showMonitorBrowserFeedback('Chưa chọn kênh.', true);
            button.disabled = true;
            showMonitorBrowserFeedback('Đang đưa cửa sổ Orbita 146 ra màn hình PC chạy agent…');
            try {
                const result = await apiCmd('show_browser', { channel_id: channelId });
                if (!result?.changed) throw new Error('Chưa tìm thấy cửa sổ Orbita 146 đang mở.');
                if (monitorSelectedChannelId === channelId) showMonitorBrowserFeedback('Đã hiện Orbita 146 trên màn hình PC chạy agent.');
            } catch (e) {
                if (monitorSelectedChannelId === channelId) showMonitorBrowserFeedback(e.message, true);
            } finally {
                button.disabled = false;
            }
        };
        byId('tfMonGroupBtn').onclick = (ev) => {
            ev.stopPropagation();
            const snap = latestState?.snapshot || {};
            const groups = snap.groups || [];
            const allCh = snap.channels || [];
            const items = groups.map((g) => {
                const cnt = allCh.filter((c) => c.group_id === g.id).length;
                const fl = regionFlagImg(g.country_region, 'w-4 h-3', '');
                return `<button type="button" data-tf-mongrp="${esc(g.id)}" class="tf-util-item">${fl}<span>${esc(g.name)} (${cnt} kênh)</span></button>`;
            }).join('');
            openCustomDropdown(byId('tfMonGroupBtn'), items || '<div class="px-3 py-1.5 text-xs text-slate-400">Chưa có nhóm</div>', { align: 'left', key: 'tfMonGroupBtn' });
            byId('tfCustomDropdownMenu')?.querySelectorAll('[data-tf-mongrp]').forEach((b) => {
                b.onclick = async () => {
                    const gid = b.getAttribute('data-tf-mongrp');
                    closeFloatingMenus();
                    const cids = allCh.filter((c) => c.group_id === gid).map((c) => c.id);
                    const dims = getMonitorViewportDims();
                    monitorLastCardsSig = '';
                    monitorUploadIds = cids;
                    await apiCmd('monitor_open', { group_id: gid, channel_ids: cids, ...dims }).catch(() => {});
                    refreshState(true);
                };
            });
        };

        // Interactive click & scroll forwarding + auto-fit modal width to EXACT Chrome inner aspect ratio (0px bars!)
        const liveImg = byId('tfMonLiveImg');
        let lastFittedRatio = 0;
        liveImg.addEventListener('load', () => {
            const nw = liveImg.naturalWidth || 0;
            const nh = liveImg.naturalHeight || 0;
            const box = byId('tfMonDialogBox');
            const vp = byId('tfMonViewport');
            if (!nw || !nh || !monitorModalOpen || !monitorLastFrameKey) return;
            liveImg.classList.remove('hidden');
            byId('tfMonPlaceholder')?.classList.add('hidden');
            byId('tfMonLiveBadge')?.classList.remove('hidden');
            if (monitorLoginIds.length) return;
            if (!box || !vp) return;
            const ratio = nw / nh;
            if (Math.abs(ratio - lastFittedRatio) < 0.015) return;
            lastFittedRatio = ratio;
            const vpH = vp.clientHeight || 660;
            const chromeExtraW = Math.max(330, box.clientWidth - vp.clientWidth);
            const idealW = Math.round(chromeExtraW + vpH * ratio);
            box.style.width = `min(97vw, ${Math.max(1080, idealW)}px)`;
        });
        function calcBrowserCoords(e) {
            const rect = liveImg.getBoundingClientRect();
            const natW = liveImg.naturalWidth || 1440;
            const natH = liveImg.naturalHeight || 810;
            if (!rect.width || !rect.height) return null;
            const scale = Math.min(rect.width / natW, rect.height / natH);
            const drawW = natW * scale;
            const drawH = natH * scale;
            const offX = (rect.width - drawW) / 2;
            const offY = (rect.height - drawH) / 2;
            const relX = (e.clientX - rect.left - offX) / scale;
            const relY = (e.clientY - rect.top - offY) / scale;
            if (relX < 0 || relY < 0 || relX > natW || relY > natH) return null;
            return { x: relX, y: relY };
        }
        liveImg.addEventListener('click', (e) => {
            if (!monitorSelectedChannelId) return;
            const pt = calcBrowserCoords(e);
            if (!pt) return;
            apiCmd('monitor_interact', { channel_id: monitorSelectedChannelId, kind: 'click', x: pt.x, y: pt.y }).then(() => refreshState(true)).catch(() => {});
        });
        let wheelCooldown = 0;
        liveImg.addEventListener('wheel', (e) => {
            if (!monitorSelectedChannelId) return;
            e.preventDefault();
            const now = Date.now();
            if (now - wheelCooldown < 250) return;
            wheelCooldown = now;
            const pt = calcBrowserCoords(e) || { x: 720, y: 405 };
            apiCmd('monitor_interact', { channel_id: monitorSelectedChannelId, kind: 'scroll', x: pt.x, y: pt.y, delta_y: e.deltaY }).then(() => refreshState(true)).catch(() => {});
        }, { passive: false });

        return el;
    }

    function getMonitorChannelIds(snap) {
        if (monitorLoginIds.length) return monitorLoginIds;
        if (monitorUploadIds !== null) return monitorUploadIds;
        const ms = snap?.monitor_session || {};
        const active = snap?.monitor_active_upload_ids ?? snap?.active_upload_ids ?? [];
        const queued = snap?.monitor_queued_upload_ids ?? snap?.queued_upload_ids ?? [];
        const openB = snap?.open_browser_ids || [];
        const hidden = new Set((snap?.active_upload_ids || []).filter(cid => !active.includes(cid)));
        const fromSession = (ms.channel_ids || []).filter(cid => !hidden.has(cid));
        const merged = Array.from(new Set([...fromSession, ...active, ...queued, ...openB]));
        if (merged.length) return merged;
        if (monitorSelectedChannelId && !hidden.has(monitorSelectedChannelId)) return [monitorSelectedChannelId];
        const picked = Array.from(selectedChannelIds || []).filter(cid => !hidden.has(cid));
        if (picked.length) return picked;
        return [];
    }

    function openUploadMonitorModal(focusChannelId = '', loginIds = [], uploadIds = null) {
        const modal = ensureUploadMonitorModal();
        monitorLoginIds = loginIds;
        monitorUploadIds = uploadIds;
        monitorLastLoginChannelId = '';
        monitorModalOpen = true;
        monitorSingleView = false;
        monitorLogPinnedBottom = true;
        monitorLastCardsSig = '';
        monitorLastTabsSig = '';
        monitorLastFrameKey = '';
        monitorLastLogSig = '';
        if (focusChannelId) monitorSelectedChannelId = focusChannelId;
        modal.classList.remove('hidden');
        const snap = latestState?.snapshot || null;
        if (snap) renderUploadMonitorModal(snap);
        requestAnimationFrame(() => {
            syncMonitorViewportToAgent(true);
            refreshState(true);
        });
        if (monitorLiveTimer) clearTimeout(monitorLiveTimer);
        const pollMonitor = () => {
            if (!monitorModalOpen) return;
            if (!document.hidden) void refreshState(true);
            const waitingForPreview = byId('tfMonLiveImg')?.classList.contains('hidden')
                && Boolean(latestState?.snapshot?.monitor_active_upload_ids?.length || latestState?.snapshot?.auto_login?.running);
            monitorLiveTimer = setTimeout(pollMonitor, waitingForPreview ? 350 : 850);
        };
        monitorLiveTimer = setTimeout(pollMonitor, 350);
    }

    function closeUploadMonitorModal() {
        monitorModalOpen = false;
        byId('tfMonGrid')?.replaceChildren();
        monitorLoginIds = [];
        monitorUploadIds = null;
        monitorLastLoginChannelId = '';
        const imgEl = byId('tfMonLiveImg');
        if (imgEl) {
            imgEl.removeAttribute('src');
            imgEl.classList.add('hidden');
        }
        monitorLastFrameKey = '';
        byId('tfModalUploadMonitor')?.classList.add('hidden');
        if (monitorLiveTimer) { clearTimeout(monitorLiveTimer); monitorLiveTimer = null; }
        renderAll();
    }

    function openFolderMonitorAfterStart(result) {
        if (!result?.queued?.length || !(result.open_monitor ?? folderMonitorEnabled()) || monitorLoginIds.length) return;
        openUploadMonitorModal(result.queued[0], [], result.queued);
    }

    function syncUploadMonitorFromSnap(snap) {
        if (!snap) return;
        // Legacy agents use the same auto-open event for YouTube and folder jobs.
        // Open from the explicit folder command result until the agent can distinguish them.
        if (!Array.isArray(snap.monitor_active_upload_ids)) {
            monitorLastAutoOpenSeq = null;
            if (monitorModalOpen) renderUploadMonitorModal(snap);
            return;
        }
        const ms = snap.monitor_session || {};
        const active = snap.monitor_active_upload_ids;
        const seq = Number(ms.auto_open_seq || 0);
        if (monitorLastAutoOpenSeq === null) {
            monitorLastAutoOpenSeq = seq;
            if (active.length > 0 && !monitorModalOpen) {
                openUploadMonitorModal(active.includes(ms.selected_channel_id) ? ms.selected_channel_id : active[0]);
            }
        } else if (seq > monitorLastAutoOpenSeq) {
            monitorLastAutoOpenSeq = seq;
            const visibleJobs = new Set([...active, ...(snap.monitor_queued_upload_ids || []), ...(snap.monitor_render_queued_ids ?? snap.render_queued_ids ?? [])]);
            const folderChannel = [ms.selected_channel_id, ...(ms.channel_ids || [])].find(cid => visibleJobs.has(cid));
            if (folderChannel) {
                if (!monitorModalOpen) openUploadMonitorModal(folderChannel);
                else if (!monitorLoginIds.length && (monitorUploadIds === null || monitorUploadIds.includes(folderChannel))) {
                    monitorSelectedChannelId = folderChannel;
                }
            }
        }
        if (monitorModalOpen) {
            renderUploadMonitorModal(snap);
        }
    }

    function monitorNetworkDetails(channel, fallbackCountry = '') {
        const rt = channel?.runtime || {};
        let text = String(rt.proxy_display || '').trim();
        let country = String(rt.proxy_country_code || '').trim();
        if (!text && channel) {
            const proxy = String(channel.effective_proxy || channel.proxy || '').trim();
            const region = String(channel.pia_region || '').trim();
            if (proxy) {
                const endpoint = proxy.replace(/^[a-z0-9]+:\/\//i, '').replace(/^[^@]+@/, '');
                text = `Proxy: ${endpoint}`;
            } else if (region && region !== 'none') {
                text = `PIA: ${region}`;
                country = region;
            } else {
                text = 'Mạng máy · Không dùng proxy';
            }
        }
        if (rt.pia_exit_ip && text && !text.includes(rt.pia_exit_ip) && !text.includes('Không dùng proxy')) {
            text += ` · IP: ${rt.pia_exit_ip}`;
        }
        const flag = text && !text.includes('Không dùng proxy')
            ? regionFlagImg(country || fallbackCountry, 'w-5 h-3.5', '') : '';
        return { text, flag };
    }

    function renderMonitorGrid(grid, ids, chMap, frames, groupCountries, onSelect) {
        const show = ids.length > 1 && !monitorSingleView;
        grid.classList.toggle('hidden', !show);
        byId('tfMonSingleHeader')?.classList.toggle('hidden', show);
        byId('tfMonGridBtn').classList.toggle('hidden', !monitorSingleView || ids.length < 2);
        if (!show) {
            grid.replaceChildren();
            return false;
        }
        const token = typeof getVipToken === 'function' ? getVipToken() : (localStorage.getItem('tikflow_vip_token') || '');
        grid.classList.toggle('grid-rows-2', ids.length > 2);
        grid.classList.toggle('grid-rows-1', ids.length === 2);
        ids.forEach((id, index) => {
            const channel = chMap[id];
            const runtime = channel.runtime || {};
            const frame = frames[id];
            let tile = grid.children[index];
            if (tile?.dataset.channelId !== id) {
                const next = document.createElement('div');
                next.dataset.channelId = id;
                next.dataset.tfPreviewTile = '';
                next.className = 'min-h-0 min-w-0 flex flex-col overflow-hidden rounded border border-sky-500/60 bg-[#102438]';
                next.innerHTML = `
                    <div class="flex shrink-0 items-center justify-between gap-2 border-b border-sky-500/50 bg-[#0f243e] px-2 py-1">
                        <div data-tf-preview-header class="flex min-w-0 flex-1 flex-nowrap items-center gap-1 whitespace-nowrap text-[11px] font-semibold"></div>
                        <div class="flex shrink-0 items-center gap-1 whitespace-nowrap text-[10px]">
                            <span data-tf-preview-direct class="hidden rounded border border-sky-600 px-1 text-sky-200">Trực tiếp từ máy</span>
                            <button data-tf-preview-native type="button" class="rounded border border-sky-600 px-1.5 text-sky-100">Hiện Chrome</button>
                            <span data-tf-preview-live class="hidden font-semibold text-green-400">● Live Browser</span>
                        </div>
                    </div>
                    <button data-tf-preview-body type="button" class="relative block flex-1 min-h-0 w-full cursor-pointer" title="Focus kênh này trong bảng">
                        <img class="hidden absolute inset-0 w-full h-full object-contain" draggable="false" alt="">
                        <span class="absolute inset-0 flex items-center justify-center p-2 text-xs text-slate-200"></span>
                    </button>`;
                next.querySelector('[data-tf-preview-body]').onclick = () => onSelect(id);
                const native = next.querySelector('[data-tf-preview-native]');
                native.onclick = async () => {
                    native.disabled = true;
                    try {
                        await apiCmd('show_browser', { channel_id: id });
                    } catch (error) {
                        showMonitorBrowserFeedback(error.message, true);
                    } finally {
                        native.disabled = false;
                    }
                };
                if (tile) tile.replaceWith(next);
                else grid.appendChild(next);
                tile = next;
            }
            tile.dataset.selected = String(id === monitorSelectedChannelId);
            const header = tile.querySelector('[data-tf-preview-header]');
            const { text, flag } = monitorNetworkDetails(channel, groupCountries[channel.group_id]);
            const tabs = frame?.tabs || [];
            const tabMarkup = tabs.length > 1 ? tabs.map((tab, index) =>
                `<button type="button" data-tf-preview-tab="${esc(tab.id)}" class="rounded px-1 text-sky-100 ${tab.id === frame.active_tab_id ? 'bg-sky-700' : 'bg-sky-900/60'}">[Tab ${index + 1}]</button>`
            ).join('') : '<span class="text-sky-400">[Tab 1] ·</span>';
            const headerMarkup = `<span class="text-sky-400" aria-hidden="true">🌐</span>${tabMarkup}
                <span class="shrink-0 text-amber-300">${esc(channel.username || channel.display_name || id)}</span>
                ${flag}<span class="min-w-0 truncate text-[#7fffd4]" title="${esc(text)}">${esc(text)}</span>`;
            if (header.dataset.markup !== headerMarkup) {
                header.dataset.markup = headerMarkup;
                header.innerHTML = headerMarkup;
                header.querySelectorAll('[data-tf-preview-tab]').forEach((tab) => {
                    tab.onclick = () => apiCmd('monitor_select', {
                        channel_id: id, tab_id: tab.dataset.tfPreviewTab, ...getMonitorViewportDims(),
                    }).then(() => refreshState(true)).catch((error) => showMonitorBrowserFeedback(error.message, true));
                });
            }
            tile.querySelector('[data-tf-preview-native]').classList.toggle('hidden', !runtime.pid);
            const live = tile.querySelector('[data-tf-preview-live]');
            const direct = tile.querySelector('[data-tf-preview-direct]');
            const image = tile.querySelector('[data-tf-preview-body] > img');
            const placeholder = image.nextElementSibling;
            const stopping = ['stopping', 'stopped'].includes(runtime.status);
            const key = stopping ? '' : frame?.has_stream ? `stream:${runtime.pid || 0}`
                : frame?.image_b64 ? `frame:${frame.captured_at || ''}:${frame.image_b64.length}` : '';
            const waitingForPia = !runtime.pid && String(runtime.message || '').startsWith('Chờ IP PIA');
            placeholder.textContent = stopping ? 'Đang dừng…'
                : waitingForPia ? runtime.message
                : frame ? 'Đang nhận khung hình…' : 'Đang mở Orbita 146…';
            if ((image.dataset.frameKey || '') === key) return;
            image.dataset.frameKey = key;
            live.classList.add('hidden');
            direct.classList.add('hidden');
            image.removeAttribute('crossorigin');
            image.classList.add('hidden');
            placeholder.classList.remove('hidden');
            image.onload = () => {
                if (!image.getAttribute('src')) return;
                image.classList.remove('hidden');
                placeholder.classList.add('hidden');
                live.classList.remove('hidden');
            };
            image.onerror = () => {
                if (image.crossOrigin === 'anonymous') return; // The local stream handler restores relay.
                image.classList.add('hidden');
                placeholder.classList.remove('hidden');
                image.dataset.frameKey = '';
                live.classList.add('hidden');
            };
            if (key.startsWith('stream:')) {
                const relayUrl = `/api/uploader-agent/stream/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}&p=${encodeURIComponent(runtime.pid || 0)}&t=${Date.now()}`;
                image.src = relayUrl;
                void preferLocalMonitorStream(image, id, relayUrl, () => image.isConnected && image.dataset.frameKey === key,
                    { onResult: (isDirect) => direct.classList.toggle('hidden', !isDirect) });
            } else if (key) image.src = `data:image/jpeg;base64,${frame.image_b64}`;
            else image.removeAttribute('src');
        });
        while (grid.children.length > ids.length) grid.lastElementChild.remove();
        return true;
    }

    function renderUploadMonitorModal(snap) {
        const modal = byId('tfModalUploadMonitor');
        if (!modal || modal.classList.contains('hidden')) return;
        const allCh = snap.channels || [];
        const chMap = Object.fromEntries(allCh.map((c) => [c.id, c]));
        const groups = snap.groups || [];
        const ms = snap.monitor_session || {};
        const frames = snap.browser_frames || {};
        const openSet = new Set(snap.open_browser_ids || []);
        const rs = snap.run_settings || {};
        const loginMonitor = monitorLoginIds.length > 0;
        const loginRunning = loginMonitor && Boolean(snap.auto_login?.running);
        const activeLoginId = loginRunning ? snap.auto_login.active_channel_id : '';
        const loginResults = new Map((snap.auto_login?.results || []).map((result) => [result.channel_id, result]));
        const activeSet = new Set(loginMonitor ? [] : (snap.active_upload_ids || []));
        const queuedSet = new Set(loginMonitor
            ? (loginRunning ? monitorLoginIds.filter((id) => id !== activeLoginId && !loginResults.has(id)) : [])
            : [...(snap.queued_upload_ids || []), ...(snap.render_queued_ids || [])]);
        const inactiveLoginText = 'Không có lượt đăng nhập đang chạy. Bấm Đăng nhập TikTok để bắt đầu lượt mới.';
        if (activeLoginId && monitorLoginIds.includes(activeLoginId)) {
            activeSet.add(activeLoginId);
            if (activeLoginId !== monitorLastLoginChannelId) {
                monitorLastLoginChannelId = activeLoginId;
                monitorSelectedChannelId = activeLoginId;
            }
        }
        byId('tfMonBtnStartAll')?.classList.toggle('hidden', loginMonitor);
        const isRunning = (id) => {
            if (loginMonitor) return activeSet.has(id);
            const status = chMap[id]?.runtime?.status;
            return ['uploading', 'rendering', 'stopping'].includes(status)
                || (activeSet.has(id) && !['done', 'stopped', 'error'].includes(status));
        };
        const scopedIds = getMonitorChannelIds(snap).filter((id) => Boolean(chMap[id]));
        const stopButton = byId('tfMonBtnStopAll');
        if (stopButton) {
            const running = scopedIds.filter(isRunning);
            const queued = scopedIds.some((id) => queuedSet.has(id));
            const stopping = !loginMonitor && !queued && running.length > 0
                && running.every((id) => chMap[id]?.runtime?.status === 'stopping');
            const canStop = loginMonitor ? loginRunning : queued || running.length > 0;
            stopButton.disabled = !canStop || monitorStopPending || stopping;
            stopButton.textContent = monitorStopPending || stopping ? '■ Đang dừng…' : '■ Dừng';
        }

        let ids = scopedIds;
        if (monitorFilterText) {
            ids = ids.filter((id) => {
                const c = chMap[id];
                const rt = c?.runtime || {};
                const hay = `${c?.username || ''} ${c?.display_name || ''} ${rt.stage || ''} ${rt.message || ''}`.toLowerCase();
                return hay.includes(monitorFilterText);
            });
        }
        if (!monitorSelectedChannelId || !ids.includes(monitorSelectedChannelId)) {
            monitorSelectedChannelId = (ms.selected_channel_id && ids.includes(ms.selected_channel_id))
                ? ms.selected_channel_id
                : (ids[0] || '');
        }
        const finishedPreview = (rt) => Boolean(rt.finalizing_upload)
            || ['done', 'stopping', 'stopped', 'error'].includes(rt.status)
            || (rt.finalizing_upload === undefined && rt.status === 'uploading' && monitorUploadConfirmed(rt));
        const gridIds = loginMonitor ? [] : ids.filter((id) => activeSet.has(id)
            && !finishedPreview(chMap[id].runtime || {})).slice(0, 4);
        if (gridIds.length && !gridIds.includes(monitorSelectedChannelId)
            && (!monitorSingleView || finishedPreview(chMap[monitorSelectedChannelId]?.runtime || {}))) {
            monitorSelectedChannelId = gridIds.find((id) => frames[id]?.has_stream || frames[id]?.image_b64) || gridIds[0];
        }

        // Group header & counts
        const gid = ms.group_id || (chMap[monitorSelectedChannelId]?.group_id) || selectedGroupId;
        const grp = groups.find((g) => g.id === gid);
        const flagHtml = grp ? regionFlagImg(grp.country_region, 'w-4 h-3', '') : '';
        if (byId('tfMonGroupTitle')) {
            byId('tfMonGroupTitle').innerHTML = `${flagHtml}<span>Nhóm đang chạy: ${esc(grp ? grp.name : 'Tất cả')} - ${ids.length} kênh</span>`;
        }
        if (byId('tfMonCountText')) byId('tfMonCountText').innerHTML = `Đang có <span style="color:#ffd400;">${ids.length}</span> kênh`;
        if (byId('tfMonSidebarSummary')) {
            const totalPending = ids.reduce((s, id) => s + Number(chMap[id]?.pending_videos || 0), 0);
            byId('tfMonSidebarSummary').textContent = `Tổng: ${ids.length} kênh · ${totalPending} video chờ`;
        }
        if (byId('tfMonQueueLabel')) byId('tfMonQueueLabel').textContent = loginMonitor ? 'Đăng nhập TikTok' : (ms.queue_label || 'Dự án mặc định');

        // Sync bottom settings
        syncUploadCheckboxes(snap);
        if (byId('tfMonSelParallel') && document.activeElement !== byId('tfMonSelParallel')) {
            byId('tfMonSelParallel').value = String(rs.parallel_profiles ?? 1);
        }
        if (byId('tfMonSelDelay') && document.activeElement !== byId('tfMonSelDelay')) {
            byId('tfMonSelDelay').value = String(Math.round(Number(rs.upload_delay_seconds ?? 1)));
        }

        // Left channel cards — DIFF-GUARDED + 1:1 Desktop video rows with % badges!
        const listEl = byId('tfMonChannelList');
        if (listEl) {
            const cardsSig = `${monitorSelectedChannelId}|${loginMonitor}|${loginRunning}|` + ids.map((cid) => {
                const rt = chMap[cid]?.runtime || {};
                const vsig = (rt.videos || []).map((v) => `${v.name}:${v.status}:${v.percent}`).join(',');
                return `${cid}:${activeSet.has(cid)?1:0}:${queuedSet.has(cid)?1:0}:${rt.status||''}:${rt.stage||''}:${rt.message||''}:${rt.progress||0}:${monitorUploadConfirmed(rt)}:${vsig}`;
            }).join('||');
            if (cardsSig !== monitorLastCardsSig) {
                monitorLastCardsSig = cardsSig;
                if (!ids.length) {
                    listEl.innerHTML = `<div class="rounded-[6px] border border-dashed border-[#0284c7]/60 p-4 text-center text-[11px] text-slate-200">Chưa có kênh nào trong bảng theo dõi.</div>`;
                } else {
                    listEl.innerHTML = ids.map((cid, idx) => {
                        const c = chMap[cid];
                        const rt = c.runtime || {};
                        const isSel = cid === monitorSelectedChannelId;
                        const isRun = activeSet.has(cid) || (!loginMonitor && (rt.status === 'uploading' || rt.status === 'rendering'));
                        const loginResult = loginMonitor ? loginResults.get(cid) : null;
                        const isErr = loginMonitor ? loginResult?.success === false : rt.status === 'error';
                        const isDone = loginMonitor ? loginResult?.success === true : rt.status === 'done';
                        const stText = loginMonitor && !isRun && !queuedSet.has(cid) && !loginResult
                            ? 'Không chạy'
                            : rt.message || rt.stage || (isRun ? 'Đang chạy…' : (queuedSet.has(cid) ? 'Đang chờ…' : (isDone ? 'Hoàn tất' : 'Sẵn sàng')));
                        const stColor = isErr ? '#ff9aaa' : (isRun ? '#7fffe3' : (isDone ? '#bae6fd' : '#e2e8f0'));
                        const confirmed = monitorUploadConfirmed(rt);
                        const pct = confirmed ? 100 : Math.max(0, Math.min(100, Number(rt.progress) || 0));
                        const vList = Array.isArray(rt.videos) ? rt.videos : [];
                        const videoRowsHtml = vList.map((v) => {
                            const cleanTitle = String(v.name || '').replace(/^\[@?[^\]]+\]\s*/, '').trim() || v.name || 'video.mp4';
                            const vst = String(v.status || 'ready');
                            let b1Text = 'Sẵn sàng';
                            let b1Style = 'border:1px solid #0284c7;color:#7dd3fc;background:rgba(2,132,199,0.25);';
                            if (vst === 'uploading') {
                                b1Text = 'Đang upload';
                                b1Style = 'border:1px solid #22c55e;color:#86efac;background:rgba(34,197,94,0.32);';
                            } else if (vst === 'done') {
                                b1Text = 'Đã đăng';
                                b1Style = 'border:1px solid #84cc16;color:#bef264;background:rgba(132,204,22,0.35);';
                            }
                            const pctBadge = vst === 'uploading' && v.percent && vList.length > 1
                                ? `<span class="px-1.5 h-[20px] inline-flex items-center justify-center rounded-[3px] text-[10px] font-bold shrink-0" style="border:1px solid #38bdf8;color:#7dd3fc;background:rgba(2,132,199,0.35);">${esc(v.percent)}</span>`
                                : '';
                            return `
                                <div class="flex items-center gap-1 h-[20px]" title="${esc(v.name || '')}">
                                    <span class="text-[11px] shrink-0">🎬</span>
                                    <div class="flex-1 min-w-0 h-[20px] flex items-center px-1.5 rounded-[4px] text-[10px] font-semibold text-[#e2f3ff] truncate" style="background:rgba(18,40,68,0.7);border:1px solid #1e4976;">${esc(cleanTitle)}</div>
                                    <span class="px-1.5 h-[20px] inline-flex items-center justify-center rounded-[3px] text-[10px] font-bold shrink-0" style="${b1Style}">${b1Text}</span>
                                    ${pctBadge}
                                </div>
                            `;
                        }).join('');
                        const showProgress = isRun || confirmed;
                        return `
                            <div data-tf-mon-card="${esc(cid)}" class="rounded-[6px] p-2 cursor-pointer space-y-1.5" style="background:${isSel ? 'rgba(26,56,98,0.92)' : 'rgba(16,36,64,0.72)'};border:${isSel ? '1.5px solid #38bdf8' : '1px solid rgba(2,132,199,0.55)'};${monitorCardFocus?.id === cid && Date.now() - monitorCardFocus.at < 900 ? `animation:tf-monitor-card-focus 900ms linear -${Date.now() - monitorCardFocus.at}ms;` : ''}">
                                <div class="flex items-center justify-between gap-1.5">
                                    <div class="flex items-center gap-1.5 min-w-0 flex-1">
                                        <span class="text-[11px]" style="color:${isRun ? '#4ade80' : '#38bdf8'};">🌐</span>
                                        <span class="text-[11.5px] font-semibold truncate" style="color:#ffe27a;">${idx + 1}. ${esc(c.username || c.email)}</span>
                                    </div>
                                    <div class="flex items-center gap-1 shrink-0">
                                        <button type="button" data-tf-mon-play="${esc(cid)}" title="Bắt đầu kênh này" class="w-5 h-5 rounded bg-slate-900/70 hover:bg-[#16a34a] text-slate-200 hover:text-white text-[9px] flex items-center justify-center">▶</button>
                                        <button type="button" data-tf-mon-stop="${esc(cid)}" ${(isRunning(cid) || queuedSet.has(cid)) && rt.status !== 'stopping' ? '' : 'disabled'} title="Dừng kênh này" class="w-5 h-5 rounded bg-slate-900/70 text-slate-200 text-[9px] flex items-center justify-center">■</button>
                                        <button type="button" data-tf-mon-eye="${esc(cid)}" title="Hiện cửa sổ Chrome gốc" class="w-5 h-5 rounded bg-slate-900/70 hover:bg-[#0284c7] text-slate-200 hover:text-white text-[9px] flex items-center justify-center">👁</button>
                                        <button type="button" data-tf-mon-del="${esc(cid)}" title="Xóa khỏi bảng" class="w-5 h-5 rounded bg-slate-900/70 hover:bg-[#b91c1c] text-slate-200 hover:text-white text-[9px] flex items-center justify-center">🗑</button>
                                    </div>
                                </div>
                                ${videoRowsHtml}
                                <div class="text-[10.5px] truncate text-center font-semibold" title="${esc(stText)}" style="color:${stColor};">Trạng thái: ${esc(stText)}</div>
                                ${showProgress ? `<div class="flex items-center gap-1.5"><div class="flex-1 min-w-0 h-1.5 rounded-full bg-slate-900/90 overflow-hidden" role="progressbar" aria-label="Tiến trình upload" aria-valuenow="${pct}"><div class="h-full bg-gradient-to-r from-[#0284c7] to-[#22c55e]" style="width:${pct}%"></div></div><span class="shrink-0 tabular-nums text-[10px] font-bold text-cyan-200 whitespace-nowrap">${pct}%</span></div>` : ''}
                            </div>
                        `;
                    }).join('');

                    listEl.querySelectorAll('[data-tf-mon-card]').forEach((card) => {
                        card.onclick = (e) => {
                            if (e.target.closest('button')) return;
                            monitorSelectedChannelId = card.getAttribute('data-tf-mon-card');
                            monitorLastCardsSig = '';
                            monitorLastFrameKey = '';
                            const dims = getMonitorViewportDims();
                            apiCmd('monitor_select', { channel_id: monitorSelectedChannelId, ...dims }).then(() => refreshState(true)).catch(() => {});
                            renderUploadMonitorModal(snap);
                        };
                    });
                    listEl.querySelectorAll('[data-tf-mon-play]').forEach((b) => {
                        b.onclick = (e) => { e.stopPropagation(); void runStartChannels([b.getAttribute('data-tf-mon-play')], undefined, { fromMonitor: true }); };
                    });
                    listEl.querySelectorAll('[data-tf-mon-stop]').forEach((b) => {
                        b.onclick = (e) => { e.stopPropagation(); apiCmd('stop_channel', { channel_id: b.getAttribute('data-tf-mon-stop') }).then(() => refreshState(true)).catch((err) => toast(err.message, 'error')); };
                    });
                    listEl.querySelectorAll('[data-tf-mon-eye]').forEach((b) => {
                        b.onclick = (e) => { e.stopPropagation(); apiCmd('show_browser', { channel_id: b.getAttribute('data-tf-mon-eye') }).then(() => toast('Đã hiện cửa sổ Chrome trên màn hình máy chủ.', 'success')).catch((err) => toast(err.message, 'error')); };
                    });
                    listEl.querySelectorAll('[data-tf-mon-del]').forEach((b) => {
                        b.onclick = (e) => {
                            e.stopPropagation();
                            const id = b.getAttribute('data-tf-mon-del');
                            apiCmd('monitor_remove_channel', { channel_id: id }).then(() => {
                                if (monitorUploadIds !== null) monitorUploadIds = monitorUploadIds.filter((cid) => cid !== id);
                                return refreshState(true);
                            }).catch((err) => toast(err.message, 'error'));
                        };
                    });
                }
            }
        }

        // Stats pill
        const runCnt = ids.filter(isRunning).length;
        const errCnt = ids.filter((id) => loginMonitor ? loginResults.get(id)?.success === false : chMap[id]?.runtime?.status === 'error').length;
        const waitCnt = ids.filter((id) => queuedSet.has(id) && !isRunning(id)).length;
        if (byId('tfMonStatTotal')) byId('tfMonStatTotal').textContent = String(ids.length);
        if (byId('tfMonStatRun')) byId('tfMonStatRun').textContent = String(runCnt);
        if (byId('tfMonStatErr')) byId('tfMonStatErr').textContent = String(errCnt);
        if (byId('tfMonStatWait')) byId('tfMonStatWait').textContent = String(waitCnt);

        const grid = byId('tfMonGrid');
        const groupCountries = Object.fromEntries(groups.map((group) => [group.id, group.country_region]));
        const gridVisible = grid && renderMonitorGrid(grid, gridIds, chMap, frames, groupCountries, (id) => {
            monitorSelectedChannelId = id;
            monitorCardFocus = { id, at: Date.now() };
            monitorLastCardsSig = '';
            renderUploadMonitorModal(latestState?.snapshot || snap);
            const card = listEl?.querySelector(`[data-tf-mon-card="${CSS.escape(id)}"]`);
            const tile = grid.querySelector(`[data-channel-id="${CSS.escape(id)}"]`);
            card?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            tile?.animate(
                [{ boxShadow: 'inset 0 0 0 2px #7dd3fc' }, { boxShadow: 'inset 0 0 0 2px transparent' }],
                { duration: 650, easing: 'ease-out' },
            );
        });

        // Right Live Browser Viewport + Proxy Header (1:1 Desktop UploadBrowserSlot!)
        const selCh = chMap[monitorSelectedChannelId];
        const selRt = selCh?.runtime || {};
        const frame = frames[monitorSelectedChannelId] || null;
        const tabsEl = byId('tfMonTabPills');
        const slotTitleEl = byId('tfMonSlotTitle');
        const proxyFlagEl = byId('tfMonProxyFlag');
        const proxyTextEl = byId('tfMonProxyText');
        const imgEl = byId('tfMonLiveImg');
        const phEl = byId('tfMonPlaceholder');

        if (tabsEl) {
            const tabs = frame?.tabs || [];
            const tSig = `${monitorSelectedChannelId}|${frame?.active_tab_id || ''}|${tabs.map((t) => t.id).join(',')}`;
            if (tSig !== monitorLastTabsSig) {
                monitorLastTabsSig = tSig;
                if (tabs.length > 1) {
                    tabsEl.innerHTML = tabs.map((t, i) => {
                        const act = t.id && t.id === frame.active_tab_id;
                        return `<button type="button" data-tf-mon-tab="${esc(t.id)}" class="px-2 py-0.5 rounded text-[11px] font-semibold" style="${act ? 'background:#0284c7;color:#ffffff;' : 'background:rgba(19,42,66,0.9);color:#7dd3fc;'}">[Tab ${i + 1}]</button>`;
                    }).join('');
                    tabsEl.querySelectorAll('[data-tf-mon-tab]').forEach((b) => {
                        b.onclick = () => {
                            const dims = getMonitorViewportDims();
                            apiCmd('monitor_select', { channel_id: monitorSelectedChannelId, tab_id: b.getAttribute('data-tf-mon-tab'), ...dims }).then(() => refreshState(true)).catch(() => {});
                        };
                    });
                } else {
                    tabsEl.innerHTML = `<span class="text-[12px] font-semibold text-[#38bdf8]">[Tab 1] ·</span>`;
                }
            }
        }
        if (slotTitleEl) {
            const uname = selCh ? (selCh.username || selCh.email || 'Đang chờ') : 'Đang chờ';
            if (slotTitleEl.textContent !== uname) slotTitleEl.textContent = uname;
        }
        if (proxyFlagEl && proxyTextEl) {
            const { text: pText, flag: flagHtmlP } = monitorNetworkDetails(selCh, grp?.country_region);
            if (proxyFlagEl.innerHTML !== flagHtmlP) proxyFlagEl.innerHTML = flagHtmlP;
            if (proxyTextEl.textContent !== pText) proxyTextEl.textContent = pText;
            proxyTextEl.title = pText;
        }
        if (imgEl && phEl) {
            const finalizing = !loginMonitor && (Boolean(selRt.finalizing_upload) || (selRt.status === 'uploading'
                && selRt.finalizing_upload === undefined && monitorUploadConfirmed(selRt)));
            const done = selRt.status === 'done';
            const inactiveLogin = loginMonitor && !loginRunning && !loginResults.has(monitorSelectedChannelId);
            const stopping = ['stopping', 'stopped'].includes(selRt.status);
            const hidePreview = gridVisible || stopping || finalizing || done || (loginMonitor && !activeSet.has(monitorSelectedChannelId));
            const loginStreamKey = `mjpeg:${monitorSelectedChannelId}:login`;
            const keepLoginStream = loginMonitor && activeSet.has(monitorSelectedChannelId)
                && monitorLastFrameKey === loginStreamKey;
            const hasBinaryStream = !hidePreview && (Boolean(frame?.has_stream) || keepLoginStream);
            const hasB64 = !hidePreview && Boolean(frame?.image_b64);
            byId('tfMonShowNativeBtn')?.classList.toggle('hidden', hidePreview);
            const directButton = byId('tfMonLocalPreviewBtn');
            directButton?.classList.toggle('hidden', !hasBinaryStream);
            const placeholderSub = byId('tfMonPlaceholderSub');
            if (placeholderSub) placeholderSub.textContent = finalizing
                ? (rs.cleanup_cache_after_finish ?? true ? 'Đang đóng Orbita 146 và dọn cache…' : 'Đang đóng Orbita 146…')
                : (done || inactiveLogin) ? '' : loginMonitor ? 'Khung hình đăng nhập sẽ hiện khi Orbita 146 mở.' : 'Orbita 146 sẽ hiện ở đây khi chạy upload từ folder.';
            if (hasBinaryStream) {
                const tok = typeof getVipToken === 'function' ? getVipToken() : (localStorage.getItem('tikflow_vip_token') || '');
                const streamKey = loginMonitor ? loginStreamKey : `mjpeg:${monitorSelectedChannelId}:${selRt.pid || 0}`;
                if (monitorLastFrameKey !== streamKey) {
                    monitorLastFrameKey = streamKey;
                    imgEl.classList.add('hidden');
                    phEl.classList.remove('hidden');
                    byId('tfMonLiveBadge')?.classList.add('hidden');
                    byId('tfMonPlaceholderText').textContent = 'Đang nhận khung hình Orbita 146…';
                    const relayUrl = `/api/uploader-agent/stream/${encodeURIComponent(monitorSelectedChannelId)}?token=${encodeURIComponent(tok)}&p=${encodeURIComponent(selRt.pid || 0)}&t=${Date.now()}`;
                    imgEl.removeAttribute('crossorigin');
                    imgEl.src = relayUrl;
                    const channelId = monitorSelectedChannelId;
                    if (directButton) {
                        directButton.disabled = false;
                        directButton.textContent = 'Xem trực tiếp';
                        directButton.onclick = () => void tryLocalMonitorStream(imgEl, channelId, streamKey, relayUrl, true);
                        void tryLocalMonitorStream(imgEl, channelId, streamKey, relayUrl);
                    }
                }
            } else if (hasB64) {
                const fKey = `b64:${monitorSelectedChannelId}:${frame.captured_at || ''}:${frame.image_b64.length}`;
                if (fKey !== monitorLastFrameKey) {
                    monitorLastFrameKey = fKey;
                    imgEl.src = `data:image/jpeg;base64,${frame.image_b64}`;
                }
            } else {
                if (monitorLastFrameKey) {
                    monitorLastFrameKey = '';
                    imgEl.removeAttribute('src');
                }
                imgEl.classList.add('hidden');
                byId('tfMonLiveBadge')?.classList.add('hidden');
                phEl.classList.remove('hidden');
                const isBusy = activeSet.has(monitorSelectedChannelId) || openSet.has(monitorSelectedChannelId);
                if (byId('tfMonPlaceholderText')) {
                    byId('tfMonPlaceholderText').textContent = inactiveLogin ? inactiveLoginText : loginMonitor
                        ? (selRt.message || 'Đang chờ mở trình duyệt đăng nhập…')
                        : stopping ? (selRt.stage || 'Đang dừng…') : done ? '✓ Đã đăng thành công' : isBusy
                        ? (selRt.message || selRt.stage || 'Đang mở Orbita 146 & nạp TikTok Studio...')
                        : 'Đang chờ trình duyệt...';
                }
            }
        }

        // Bottom Right Live Log Box — Sticky-bottom by default; NEVER jumps up or yanks down when user scrolled up!
        const logBox = byId('tfMonLogBox');
        if (logBox) {
            const idSet = new Set(ids);
            const logs = (snap.logs || []).filter((l) => l.channel_id === 'system' || idSet.has(l.channel_id) || l.channel_id === monitorSelectedChannelId).slice(-120);
            const sig = logs.length ? `${logs.length}:${logs[0].time}:${logs[logs.length - 1].time}:${logs[logs.length - 1].message}` : 'empty';
            if (sig !== monitorLastLogSig) {
                const savedTop = logBox.scrollTop;
                const savedFromBottom = logBox.scrollHeight - logBox.scrollTop;
                const lc = { info: '#e2e8f0', success: '#4ade80', warn: '#fde047', error: '#fda4af' };
                const html = logs.map((l) => {
                    const chName = chMap[l.channel_id]?.username || l.channel_id;
                    return `<div style="color:${lc[l.level] || '#e2e8f0'};"><span style="color:#94a3b8;">[${esc(l.time)}]</span> <span style="color:#38bdf8;">[${esc(chName)}]</span> ${esc(l.message)}</div>`;
                }).join('') || '<div style="color:#94a3b8;">Chưa có log upload.</div>';
                monitorLogIgnoreScroll = true;
                logBox.innerHTML = html;
                const shouldPin = monitorLogPinnedBottom || !monitorLastLogSig;
                monitorLastLogSig = sig;
                requestAnimationFrame(() => {
                    monitorLogIgnoreScroll = true;
                    if (shouldPin) {
                        logBox.scrollTop = logBox.scrollHeight;
                    } else {
                        // Giữ nguyên vị trí cuộn của người dùng, tuyệt đối không giật lên đầu hay ép xuống đáy!
                        logBox.scrollTop = Math.max(0, Math.min(savedTop, logBox.scrollHeight - logBox.clientHeight));
                        if (savedFromBottom > 0 && logBox.scrollTop === 0 && savedTop > 0) {
                            logBox.scrollTop = Math.max(0, logBox.scrollHeight - savedFromBottom);
                        }
                    }
                    setTimeout(() => { monitorLogIgnoreScroll = false; }, 30);
                });
            }
        }
    }

    // ── Polling Lifecycle ───────────────────────────────────────────────
    async function refreshState(wantFrames = false) {
        if (!isUploaderAllowed() || busyPoll) return;
        busyPoll = true;
        try {
            const requestedOwner = workspaceOwner;
            const needFrames = Boolean(
                wantFrames
                || monitorModalOpen
                || activeNav === 'auto_dedup'
                || ((latestState?.snapshot?.monitor_active_upload_ids ?? []).length > 0)
            );
            const requestedAgentId = selectedAgentId;
            let state = await apiState(needFrames, requestedAgentId);
            if (!agentSelectedManually && !state.online && state.agents?.some(agent => agent.online)) {
                state = await apiState(needFrames, '');
            }
            if (workspaceOwner !== requestedOwner || selectedAgentId !== requestedAgentId || !isUploaderAllowed()) return;
            if (state.selected_agent_id && state.selected_agent_id !== selectedAgentId) {
                selectedAgentId = state.selected_agent_id;
                closeUploadMonitorModal();
                selectedChannelIds.clear();
                uploadSettingEdits.clear();
                channelRouteEdits.clear();
            }
            latestState = applyConfirmedGroupDeletions(state, true);
            const snapshot = latestState?.snapshot;
            for (const [key, edit] of uploadSettingEdits) {
                if (!edit.saving && (snapshot?.run_settings?.[key] === edit.value
                    || (edit.rev !== undefined && snapshot?.rev >= edit.rev)
                    || Date.now() >= edit.expires)) uploadSettingEdits.delete(key);
            }
            renderAll();
        } catch (_) {
        } finally {
            busyPoll = false;
        }
    }

    function startPolling() {
        stopPolling();
        refreshState(activeNav === 'auto_dedup' || monitorModalOpen);
        pollTimer = setInterval(() => {
            if (!isActiveTab || document.hidden) return;
            refreshState(activeNav === 'auto_dedup' || monitorModalOpen);
        }, 2000);
    }

    function stopPolling() {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }

    window.loadTikTokUploaderWorkspace = () => {
        isActiveTab = true;
        if (!latestState && workspaceOwner) {
            try {
                const raw = sessionStorage.getItem('tikflow:uploader_cache:' + workspaceOwner);
                if (raw) {
                    const cached = JSON.parse(raw);
                    if (cached && cached.snapshot) {
                        latestState = cached;
                        renderAll();
                    }
                }
            } catch (_) {}
        }
        if (window.IS_STUDIO_ROUTE && !latestState) {
            if (window._studioBootReady) window._studioBootReady.activeTab = false;
            document.documentElement.classList.add('studio-booting');
        }
        byId('floatingSupportWidget')?.classList.add('hidden');
        startPolling();
    };
    window.pauseTikTokUploaderWorkspace = () => {
        isActiveTab = false;
        window.closeUploaderGroupDetail?.();
        byId('floatingSupportWidget')?.classList.remove('hidden');
        stopPolling();
    };
    window.syncTikTokUploaderTabVisibility = () => {
        const allowed = Boolean(window.IS_STUDIO_ROUTE) && isUploaderAllowed();
        const btn = byId('tabMainTikTokUploader');
        if (btn) btn.classList.toggle('hidden', !allowed);
        const owner = allowed ? String(currentVipUser.username || '').toLowerCase() : '';
        if (owner === workspaceOwner) return;
        workspaceOwner = owner;
        latestState = null;
        selectedAgentId = '';
        agentSelectedManually = false;
        channelRouteEdits.clear();
        selectedGroupId = '';
        selectedGroupScope = null;
        dedupGroupId = '';
        dashboardLogChannelId = '';
        activePresetName = '';
        activePresetData = null;
        selectedChannelIds.clear();
        uploadSettingEdits.clear();
        pendingChecks.clear();
        closeUploadMonitorModal();
        window.closeUploaderGroupDetail?.();
        byId('tiktokUploaderWorkspace')?.querySelectorAll('[id^="tfModal"], #tfGlobalOverlay').forEach(modal => modal.classList.add('hidden'));
        const savedNav = localStorage.getItem('tf_uploader_active_nav:' + owner);
        switchLeftNav(savedNav || 'dashboard');
    };
})();
