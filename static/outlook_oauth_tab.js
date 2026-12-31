/* Outlook OAuth2 Web Manager on checktiktok.site */
(() => {
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const byId = (id) => document.getElementById(id);
    const recoverySuffixKey = 'tikflow_mail_recovery_preview_suffix';
    const newPasswordKey = 'tikflow_mail_new_password_setting';
    const selectedWorkerKey = 'tikflow_mail_worker_selected';
    const recoveryDomain = 'fviainboxes.com';
    const validRecoverySuffix = /^[a-z0-9._-]{0,40}$/i;
    let recoverySuffix = '';
    let newPasswordSetting = '';
    let activeMailScope = '';
    let followNewestMailLog = true;
    try { localStorage.removeItem('tikflow_mail_new_password'); } catch (_) {}

    function previewRecoveryAddress(email, suffix) {
        if (!suffix || !validRecoverySuffix.test(suffix)) return '';
        const original = String(email || '').trim().match(/^([a-z0-9._-]+)@[^@\s]+$/i);
        if (!original) return '';
        const local = (original[1] + suffix).toLowerCase();
        if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return '';
        return local + '@' + recoveryDomain;
    }

    function currentMailScope() {
        return getOutlookMailScope();
    }

    function isMailAllowed() {
        return Boolean(activeMailScope && activeMailScope === currentMailScope());
    }

    function scopedStorageKey(key) {
        return activeMailScope === 'owner' ? key : `${key}:${activeMailScope}`;
    }

    function authHeaders() {
        const tok = typeof getVipToken === 'function' ? getVipToken() : (localStorage.getItem('tikflow_vip_token') || '');
        return {
            'Authorization': 'Bearer ' + tok,
            'Content-Type': 'application/json',
            'X-Mail-Scope': activeMailScope,
        };
    }

    // Show the tab after the account's permissions are loaded.
    const tabsWrap = byId('mainWorkspaceTabs')?.firstElementChild;
    if (tabsWrap && !byId('tabMainOutlookMail')) {
        const tabBtn = document.createElement('button');
        tabBtn.id = 'tabMainOutlookMail';
        tabBtn.type = 'button';
        tabBtn.className = 'hidden px-5 py-2.5 rounded-xl bg-transparent hover:bg-slate-800/90 text-slate-300 hover:text-white font-bold text-xs sm:text-sm flex items-center gap-2 transition whitespace-nowrap';
        tabBtn.setAttribute('data-tip', 'Đăng nhập Mail trên máy khách, lưu OAuth2\nvà đọc thư/code trên web');
        tabBtn.innerHTML = `
            <i class="fa-solid fa-envelope-open-text text-sky-400"></i>
            <span>Quản Lý Mail</span>
            <span id="outlookMailNavCount" class="hidden px-1.5 py-0.5 rounded-md bg-emerald-950 border border-emerald-500/40 text-emerald-300 font-mono text-[11px] font-extrabold tabular-nums">0</span>
        `;
        tabBtn.onclick = () => window.switchMainWorkspaceTab('outlook_mail');
        tabsWrap.appendChild(tabBtn);
    }

    // Inject Workspace Section
    const mainEl = document.querySelector('main');
    if (mainEl && !byId('outlookMailWorkspace')) {
        const sec = document.createElement('section');
        sec.id = 'outlookMailWorkspace';
        sec.className = 'hidden mt-5 pt-1';
        sec.style.cssText = 'width: min(98.8vw, 1900px); margin-left: 50%; transform: translateX(-50%);';
        sec.innerHTML = `
            <div class="rounded-2xl border border-slate-700/80 bg-[#16181d] pt-2 pb-3 px-3 shadow-2xl text-slate-200">
                <div id="omTopbarStudioTabsSlot" class="hidden mb-2 items-center justify-center flex-shrink-0"></div>
                <div id="omConnectionWarning" role="status" class="hidden mb-2 rounded-xl border border-amber-500/60 bg-amber-950/60 p-2.5 text-xs text-amber-200">
                    <span id="omConnectionWarningText"></span>
                    <button type="button" id="omRetryConnection" class="ml-2 font-bold underline">Thử kết nối lại</button>
                </div>
                <div class="mb-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-sky-700/50 bg-sky-950/20 px-3 py-2 flex-shrink-0">
                    <button type="button" id="omDownloadWorker" class="rounded-lg bg-gradient-to-r from-cyan-500 to-blue-600 px-3 py-1.5 text-xs font-bold text-white">⬇ Tải bộ cài Mail Worker</button>
                    <select id="omWorkerSelect" aria-label="Máy chạy trình duyệt Mail" class="rounded-lg border border-slate-600 bg-slate-950 px-3 py-1.5 text-xs text-slate-200"><option value="">Chọn máy chạy</option></select>
                    <button type="button" id="omRecoverySettingsOpen" class="ml-auto order-last rounded-lg border border-sky-500/50 bg-sky-900/70 px-3 py-1.5 text-xs font-bold text-sky-100 hover:bg-sky-800">
                        <i class="fa-solid fa-gear" aria-hidden="true"></i> Cài đặt
                    </button>
                    <span id="omWorkerStatus" class="text-xs text-slate-300">Mở .bat trong máy khách/máy ảo muốn chạy. Server không mở Chrome.</span>
                </div>
                <dialog id="omRecoverySettingsDialog" aria-labelledby="omRecoverySettingsTitle"
                    class="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-slate-600 bg-[#16181d] p-0 text-slate-100 shadow-2xl backdrop:bg-black/60">
                    <form id="omRecoveryPreviewForm" class="space-y-4 p-5">
                        <div class="flex items-center justify-between gap-2">
                            <h2 id="omRecoverySettingsTitle" class="font-extrabold">Cài đặt đổi mail KP & mật khẩu</h2>
                            <button type="button" id="omRecoverySettingsClose" aria-label="Đóng" class="rounded-lg bg-slate-800 px-2.5 py-1 hover:bg-slate-700">×</button>
                        </div>
                        <div class="space-y-1.5">
                            <label for="omRecoveryPreviewSuffix" class="block text-xs font-semibold">Hậu tố email khôi phục</label>
                            <div class="flex flex-wrap items-center gap-2">
                                <input id="omRecoveryPreviewSuffix" type="text" maxlength="40" autocomplete="off" spellcheck="false"
                                    value="${esc(recoverySuffix)}" placeholder="tuandzvcc"
                                    class="min-w-0 flex-1 rounded border border-slate-600 bg-slate-950 px-2 py-1.5 font-mono text-xs text-white">
                                <span class="font-mono text-xs text-slate-400">@${recoveryDomain}</span>
                            </div>
                        </div>
                        <div class="space-y-1.5">
                            <label for="omSettingsNewPassword" class="block text-xs font-semibold">Mật khẩu mới</label>
                            <input id="omSettingsNewPassword" type="text" maxlength="128" autocomplete="off" spellcheck="false"
                                value="${esc(newPasswordSetting)}" placeholder="Ít nhất 8 ký tự (chữ hoa, thường, số/ký tự)"
                                class="w-full rounded border border-slate-600 bg-slate-950 px-2 py-1.5 font-mono text-xs text-white">
                        </div>
                        <p class="text-xs text-slate-400">Hậu tố tạo mail KP mới (&lt;tên_mail&gt;&lt;hậu_tố&gt;@fviainboxes.com). Đổi mật khẩu xong bot sẽ tự lấy và cập nhật lại <b>Oauth2Token</b> mới. Bảng chỉ đổi sau khi bot chạy xong.</p>
                        <div class="flex justify-end">
                            <button type="submit" id="omRecoveryPreviewSave" class="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-blue-500">Lưu</button>
                        </div>
                    </form>
                </dialog>
                <dialog id="omEditMailDialog" aria-labelledby="omEditMailTitle"
                    class="m-auto w-[calc(100%-2rem)] max-w-lg rounded-xl border border-slate-600 bg-[#16181d] p-0 text-slate-100 shadow-2xl backdrop:bg-black/60">
                    <div id="omEditMailForm" class="space-y-4 p-5">
                        <h2 id="omEditMailTitle" tabindex="-1" autofocus class="font-extrabold outline-none">Sửa thông tin tài khoản</h2>
                        <div class="grid gap-3 sm:grid-cols-2">
                            ${[
                                ['email', 'Email Outlook', 'email'],
                                ['password', 'Mật khẩu', 'masked'],
                                ['recovery_email', 'Mail khôi phục', 'email'],
                                ['proxy', 'Proxy', 'text'],
                                ['oauth2_token', 'OAuth2 Token', 'masked'],
                                ['client_id', 'OAuth2 Client ID', 'text'],
                            ].map(([name, label, type]) => `
                                <label class="block space-y-1 text-xs font-semibold">
                                    <span>${label}</span>
                                    <input data-mail-field="${name}" type="${type === 'masked' ? 'text' : type}" ${name === 'email' ? 'required' : ''}
                                        ${type === 'masked' ? 'style="-webkit-text-security:disc"' : ''}
                                        autocomplete="off" autocapitalize="none" spellcheck="false"
                                        class="w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 font-medium text-white focus:border-sky-400">
                                </label>
                            `).join('')}
                        </div>
                        <p class="text-xs text-slate-400">Các thay đổi được lưu trong bảng TikFlow. Nếu sửa sang email khác, token cũ của tài khoản sẽ được xóa.</p>
                        <p id="omEditMailError" class="hidden text-xs text-rose-300" role="alert"></p>
                        <div class="flex justify-end gap-2">
                            <button type="button" id="omEditMailCancel" class="rounded-lg bg-slate-700 px-4 py-2 text-xs font-bold hover:bg-slate-600">Hủy</button>
                            <button type="button" id="omEditMailSave" class="rounded-lg bg-blue-600 px-4 py-2 text-xs font-bold hover:bg-blue-500 disabled:opacity-50">Lưu</button>
                        </div>
                    </div>
                </dialog>
                <div class="grid grid-cols-1 xl:grid-cols-[330px_minmax(0,1fr)] gap-3 items-stretch flex-1 min-h-0">
                    <!-- LEFT SIDEBAR (stretches full height to match right workspace) -->
                    <div class="flex flex-col gap-2.5 h-full min-h-0">
                        <div class="flex flex-col flex-1 min-h-0 gap-1.5">
                            <div class="flex items-center justify-between gap-2">
                                <label for="omMailInput" class="text-xs font-extrabold text-slate-100">Danh sách Mail<span class="block">(mail, mail|pass hoặc mail|pass|kp)</span></label>
                                <span class="shrink-0 text-center text-[11px] font-mono text-cyan-300 font-bold"><span id="omInputMailCount" class="block">0</span><span class="block">dòng</span></span>
                            </div>
                            <textarea id="omMailInput" spellcheck="false" autocomplete="off"
                                class="w-full flex-1 min-h-[140px] rounded-lg border border-slate-700 bg-[#0e1014] px-3 py-2 font-mono text-xs text-slate-200 outline-none focus:border-blue-500 resize-none"
                                placeholder="mail@example.com|password&#10;mail@example.com|password|recovery@example.com&#10;(Hỗ trợ dán chuỗi có sẵn OAuth2Token)"></textarea>
                            <div class="flex items-center justify-end gap-2 pt-0.5">
                                <button type="button" id="omBtnClearMailInput" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-bold text-slate-300 transition">Xóa ô</button>
                                <button type="button" id="omBtnImportMails" class="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 border border-blue-400/50 text-xs font-extrabold text-white shadow transition">Nạp vào Bảng</button>
                            </div>
                        </div>

                        <div class="space-y-2 pt-2.5 border-t border-slate-800 flex-shrink-0">
                            <div class="flex items-center justify-between">
                                <label class="text-xs font-extrabold text-slate-100">Proxy (IP:PORT hoặc IP:PORT:USER:PASS)</label>
                                <span id="omInputProxyCount" class="text-[11px] font-mono text-amber-300 font-bold">0 proxy</span>
                            </div>
                            <div class="flex flex-wrap items-center gap-2.5 text-xs">
                                <label class="flex items-center gap-1.5 text-slate-300 font-semibold">
                                    <span>Số luồng:</span>
                                    <input id="omSpinThreads" type="number" min="1" max="12" value="3" class="w-14 rounded border border-slate-600 bg-[#1e2129] px-2 py-1 text-center font-mono font-bold text-white outline-none focus:border-blue-500">
                                </label>
                                <label class="flex items-center gap-1.5 text-slate-300 font-semibold">
                                    <span>Timeout(s):</span>
                                    <input id="omSpinTimeout" type="number" min="60" max="600" step="30" value="240" class="w-16 rounded border border-slate-600 bg-[#1e2129] px-2 py-1 text-center font-mono font-bold text-white outline-none focus:border-blue-500">
                                </label>
                            </div>
                            <label class="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
                                <input id="omChkHideBrowser" type="checkbox" class="rounded border-slate-600 bg-slate-900 text-blue-500">
                                <span>Chạy ẩn trình duyệt trên máy đã chọn</span>
                            </label>
                            <p class="text-[11px] text-slate-400">Bỏ tích để hiện trình duyệt. CMD luôn chạy ẩn. Áp dụng từ lượt chạy tiếp theo.</p>
                            <textarea id="omProxyInput" rows="4" spellcheck="false" autocomplete="off"
                                class="w-full rounded-lg border border-slate-700 bg-[#0e1014] px-3 py-2 font-mono text-xs text-slate-200 outline-none focus:border-blue-500 resize-y"
                                placeholder="103.11.22.33:8080:user:pass&#10;45.67.89.10:3128&#10;(Để trống nếu chạy mạng trực tiếp)"></textarea>
                            <div class="flex items-center justify-end">
                                <button type="button" id="omBtnApplyProxy" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-bold text-slate-200 transition">Gán Proxy vào Bảng</button>
                            </div>
                        </div>
                    </div>

                    <!-- RIGHT MAIN WORKSPACE -->
                    <div class="flex flex-col gap-2.5 min-w-0 min-h-0">
                        <!-- Top Toolbar -->
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <div class="flex flex-wrap items-center gap-1.5">
                                <span class="text-xs font-bold text-slate-300">Quản lý Thư mục:</span>
                                <select id="omFolderSelect" class="rounded-lg border border-slate-600 bg-[#22252e] px-2.5 py-1.5 text-xs font-bold text-white outline-none focus:border-blue-500 min-w-[130px]"></select>
                                <button type="button" id="omBtnFolderAdd" class="px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-extrabold transition">Thêm</button>
                                <button type="button" id="omBtnFolderRename" class="px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-extrabold transition">Sửa</button>
                                <button type="button" id="omBtnFolderDel" class="px-2.5 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white text-xs font-extrabold transition">Xóa</button>

                                <span class="mx-1 h-4 w-px bg-slate-700"></span>
                                <button type="button" id="omBtnCheckAll" disabled class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:bg-slate-800/60 disabled:text-slate-500 disabled:border-slate-700/60 disabled:cursor-not-allowed border border-slate-600 text-xs font-bold text-slate-200 transition">Chọn hết</button>
                                <button type="button" id="omBtnUncheckAll" disabled class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:bg-slate-800/60 disabled:text-slate-500 disabled:border-slate-700/60 disabled:cursor-not-allowed border border-slate-600 text-xs font-bold text-slate-200 transition">Bỏ chọn</button>
                                <button type="button" id="omBtnCopyTikFlow" disabled class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:bg-slate-800/60 disabled:text-slate-500 disabled:border-slate-700/60 disabled:cursor-not-allowed border border-cyan-500/40 text-xs font-bold text-cyan-300 transition" data-tip="Copy các dòng đã tích chọn theo định dạng mail|pass|oauth2_token|client_id để dán thẳng vào TikFlow">Copy chuẩn TikFlow</button>
                                <button type="button" id="omBtnExportTxt" disabled class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:bg-slate-800/60 disabled:text-slate-500 disabled:border-slate-700/60 disabled:cursor-not-allowed border border-slate-600 text-xs font-bold text-slate-200 transition" data-tip="Xuất các dòng đã tích chọn ra file .TXT">Xuất TXT</button>
                            </div>

                            <div class="flex flex-wrap items-center gap-1.5">
                                <button type="button" id="omBtnStart" disabled class="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:border-slate-700 disabled:shadow-none disabled:cursor-not-allowed border border-emerald-400/50 text-xs font-extrabold text-white shadow transition">▶ Bắt Đầu</button>
                                <button type="button" id="omBtnManualLogin" disabled class="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:border-slate-700 disabled:cursor-not-allowed border border-indigo-400/50 text-xs font-bold text-white transition" title="Tự điền từ bảng. Chờ bạn nhập phần còn thiếu và mã xác minh, rồi lưu OAuth2">Đăng nhập tay</button>
                                <button type="button" id="omBtnStop" disabled class="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:border-slate-700 disabled:cursor-not-allowed border border-rose-400/50 text-xs font-extrabold text-white transition">⏹ Dừng Lại</button>
                                <button type="button" id="omBtnRetryFailed" disabled class="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 disabled:bg-slate-800 disabled:text-slate-500 disabled:border-slate-700 disabled:cursor-not-allowed border border-slate-500 text-xs font-bold text-slate-100 transition">↻ Chạy lại Lỗi</button>
                            </div>
                        </div>

                        <!-- Search & Batch Code Actions Bar -->
                        <div class="flex flex-wrap items-center gap-2">
                            <div class="relative flex-1 min-w-[200px]">
                                <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs"></i>
                                <input id="omSearchInput" type="text" autocomplete="off" spellcheck="false"
                                    placeholder="Tìm kiếm nhanh theo Email, Mail KP, IP, Code, Trạng thái..."
                                    class="w-full rounded-lg border border-slate-700 bg-[#0e1014] pl-8 pr-8 py-1.5 text-xs text-white outline-none focus:border-sky-500">
                                <button type="button" id="omBtnClearSearch" class="hidden absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white font-bold text-sm leading-none">×</button>
                            </div>
                            <span id="omFilterCount" class="text-xs font-mono font-bold text-slate-400 px-1">Hiển thị: 0/0</span>
                            <button type="button" id="omBtnEditMail" disabled title="Tích chọn một dòng để sửa" class="px-2.5 py-1.5 rounded-lg bg-indigo-700 hover:bg-indigo-600 disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed border border-indigo-400/50 text-xs font-extrabold text-white">Sửa email</button>
                            <button type="button" id="omBtnChangeRecovery" disabled class="px-2.5 py-1.5 rounded-lg bg-sky-700 hover:bg-sky-600 disabled:bg-slate-800 disabled:text-slate-500 disabled:border-slate-700 disabled:shadow-none disabled:cursor-not-allowed border border-sky-400/50 text-xs font-extrabold text-white shadow transition">Đổi mail khôi phục</button>
                            <button type="button" id="omBtnChangePassword" disabled class="px-2.5 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-600 disabled:bg-slate-800 disabled:text-slate-500 disabled:border-slate-700 disabled:shadow-none disabled:cursor-not-allowed border border-amber-400/50 text-xs font-extrabold text-white shadow transition">Đổi mật khẩu</button>
                            <button type="button" id="omBtnChangeBoth" disabled class="px-2.5 py-1.5 rounded-lg bg-violet-700 hover:bg-violet-600 disabled:bg-slate-800 disabled:text-slate-500 disabled:border-slate-700 disabled:shadow-none disabled:cursor-not-allowed border border-violet-400/50 text-xs font-extrabold text-white shadow transition">Đổi mail k.phục + Pass</button>
                            <button type="button" id="omBtnVerifyTokens" disabled class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:border-slate-700 disabled:shadow-none disabled:cursor-not-allowed border border-emerald-400/50 text-xs font-extrabold text-white shadow transition" data-tip="Kiểm tra OAuth2 Token của các dòng đã tích chọn còn đọc được Inbox không">🔍 Check Token</button>
                            <button type="button" id="omBtnDeleteSelected" disabled class="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:border-slate-700 disabled:shadow-none disabled:cursor-not-allowed border border-rose-400/50 text-xs font-extrabold text-white shadow transition" data-tip="Xóa các dòng đang tích chọn khỏi bảng">🗑 Xóa chọn</button>
                        </div>

                        <!-- Main Table (cố định đúng 12 dòng email, vượt quá thì cuộn trong bảng) -->
                        <div id="omTableScroll" class="rounded-xl border border-slate-700/90 bg-[#111317] overflow-auto h-[492px] custom-scrollbar">
                            <table class="w-full table-fixed border-collapse text-center text-xs">
                                <colgroup>
                                    <col style="width: 44px">
                                    <col style="width: 46px">
                                    <col style="width: 19%">
                                    <col style="width: 10%">
                                    <col style="width: 19%">
                                    <col style="width: 10%">
                                    <col style="width: 16%">
                                    <col style="width: 84px">
                                    <col style="width: 120px">
                                    <col style="width: 108px">
                                </colgroup>
                                <thead class="sticky top-0 z-10 bg-[#20232b] text-slate-200 border-b border-slate-700 select-none">
                                    <tr>
                                        <th class="px-2 py-2.5 text-center border-r border-slate-700/70"><input id="omMasterCheck" type="checkbox" class="rounded bg-slate-900"></th>
                                        <th class="px-2 py-2.5 text-center border-r border-slate-700/70">Stt</th>
                                        <th class="px-2 py-2.5 text-center border-r border-slate-700/70">Hotmail/Outlook</th>
                                        <th class="px-2 py-2.5 text-center border-r border-slate-700/70">Password</th>
                                        <th class="px-2 py-2.5 text-center border-r border-slate-700/70">Mail khôi phục</th>
                                        <th class="px-2 py-2.5 text-center border-r border-slate-700/70">Ip</th>
                                        <th class="px-2 py-2.5 text-center border-r border-slate-700/70">Oauth2Token</th>
                                        <th class="px-2 py-2.5 text-center border-r border-slate-700/70">Code</th>
                                        <th class="px-2 py-2.5 text-center border-r border-slate-700/70">Lấy Code</th>
                                        <th class="px-2 py-2.5 text-center">Trạng thái</th>
                                    </tr>
                                </thead>
                                <tbody id="omTableBody" class="divide-y divide-slate-800/80 font-mono text-[11.5px]">
                                    <tr><td colspan="10" class="py-16 text-center text-slate-500 font-sans">Chưa có tài khoản nào trong thư mục này. Dán danh sách bên trái rồi bấm <b>Nạp vào Bảng</b>.</td></tr>
                                </tbody>
                            </table>
                        </div>

                        <!-- Progress Bar -->
                        <div class="flex items-center gap-3">
                            <div class="relative flex-1 h-3.5 rounded-md bg-[#0e1014] border border-slate-700 overflow-hidden">
                                <div id="omProgressBar" class="h-full bg-blue-600 transition-all duration-300" style="width: 0%"></div>
                                <span id="omProgressText" class="absolute inset-0 flex items-center justify-center text-[9.5px] font-extrabold text-white leading-none drop-shadow">0%</span>
                            </div>
                            <span id="omSummaryLabel" class="text-[11px] font-extrabold text-slate-200 whitespace-nowrap">Tổng: 0 — OK: 0 | Lỗi: 0</span>
                        </div>

                        <!-- Realtime Log Console -->
                        <div id="omLogConsole" class="flex-1 min-h-[74px] rounded-xl border border-slate-700/90 bg-[#0d0f13] px-2.5 py-1.5 overflow-y-auto font-mono text-[11px] leading-snug space-y-0.5 custom-scrollbar"></div>
                    </div>
                </div>
            </div>
        `;
        mainEl.appendChild(sec);
    }

    // Inject Mailbox Viewer Modal
    if (!byId('omMailboxModal')) {
        const modal = document.createElement('div');
        modal.id = 'omMailboxModal';
        modal.className = 'fixed inset-0 z-50 bg-black/75 backdrop-blur-sm hidden flex items-center justify-center p-4';
        modal.onclick = (ev) => { if (ev.target === modal) modal.classList.add('hidden'); };
        modal.innerHTML = `
            <div class="w-full max-w-4xl rounded-2xl border border-slate-600 bg-[#151821] shadow-2xl overflow-hidden text-slate-200 flex flex-col max-h-[85vh]">
                <div class="flex items-center justify-between px-4 py-3 border-b border-slate-700 bg-[#1c202b]">
                    <div class="flex items-center gap-2 min-w-0">
                        <i class="fa-solid fa-inbox text-sky-400"></i>
                        <h3 id="omModalTitle" class="text-sm font-extrabold text-white truncate">Hộp thư OAuth2</h3>
                    </div>
                    <button type="button" onclick="document.getElementById('omMailboxModal').classList.add('hidden')" class="w-7 h-7 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-black">×</button>
                </div>
                <div class="grid grid-cols-1 md:grid-cols-[320px_minmax(0,1fr)] flex-1 min-h-[380px] overflow-hidden">
                    <div id="omModalMsgList" class="border-r border-slate-700/80 overflow-y-auto divide-y divide-slate-800 bg-[#10131a]"></div>
                    <pre id="omModalMsgBody" class="p-4 overflow-y-auto font-mono text-xs text-slate-200 whitespace-pre-wrap leading-relaxed bg-[#0c0e13] m-0">Chọn một thư bên trái để xem nội dung.</pre>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
    }

    let selectedWorkerId = '';
    function rememberWorker(id) {
        selectedWorkerId = id || '';
        if (!isMailAllowed()) return;
        try { localStorage.setItem(scopedStorageKey(selectedWorkerKey), selectedWorkerId); } catch (_) {}
    }
    function requireOnlineWorker() {
        const selected = byId('omWorkerSelect');
        if (selected?.value === '__dev__' && omState.dev_available) return true;
        if ((omState.workers || []).some(w => w.id === selected?.value && w.online && !w.revoked)) return true;
        toast(selected?.value ? 'Máy đã chọn đang Offline. Mở BAT trên máy đó và chờ Online.' : 'Chọn máy chạy trong danh sách phía trên rồi bấm Bắt Đầu.');
        selected?.focus();
        return false;
    }
    const emptyMailState = () => ({
        folders: ['Default'],
        current_folder: 'Default',
        settings: { threads: 3, timeout: 240, proxies_text: '', show_browser: true },
        rows: [],
        job: { running: false, done: 0, total: 0, ok_count: 0, err_count: 0 },
        logs: [],
    });
    let omState = emptyMailState();
    let pollTimer = null;
    let startPending = false;
    let startWarning = '';
    let startWorkerOffline = false;
    let importPending = false;
    let importRevision = 0;
    let editMailPending = false;
    let loadingCodeIds = new Set();
    let loadingInboxIds = new Set();
    let lastLogSeq = '';
    let settingsInitialized = false;

    function toast(msg) {
        if (typeof window.showToast === 'function') window.showToast(msg);
    }

    function copyText(txt, label = 'dữ liệu') {
        if (!txt) return;
        navigator.clipboard.writeText(txt).then(() => toast(`📋 Đã copy ${label}!`)).catch(() => {});
    }

    async function omApi(path, body = null) {
        if (!isMailAllowed()) throw new Error('Tài khoản chưa có quyền Quản Lý Mail.');
        const headers = authHeaders();
        if (path === 'start' && body && !body.worker_id) body = {...body, worker_id: byId('omWorkerSelect')?.value || ''};
        const res = await fetch('/api/outlook-oauth/' + path, {
            method: body ? 'POST' : 'GET',
            headers,
            body: body ? JSON.stringify(body) : undefined,
            cache: 'no-store',
        });
        const data = await res.json().catch(() => ({}));
        if (!isSameMailSession(headers)) throw new Error('Phiên Quản Lý Mail đã thay đổi.');
        if (!res.ok || data.success === false) {
            const error = new Error(data.error || `Không kết nối được dịch vụ Mail (HTTP ${res.status}). Dữ liệu chưa tải được.`);
            error.code = data.code;
            throw error;
        }
        if (path === 'state' && (!Array.isArray(data.folders) || !Array.isArray(data.rows))) {
            throw new Error('Dịch vụ Mail chưa trả danh sách. Giữ nguyên dữ liệu đang hiển thị.');
        }
        return data;
    }

    function isSameMailSession(headers) {
        return isMailAllowed() && headers['X-Mail-Scope'] === activeMailScope && headers.Authorization === authHeaders().Authorization;
    }

    function matchesSearch(row, q) {
        if (!q) return true;
        const hay = `${row.email || ''} ${row.password || ''} ${row.recovery_email || ''} ${row.ip_display || ''} ${row.last_code || ''} ${row.status || ''}`.toLowerCase();
        return q.split(/\s+/).every((part) => hay.includes(part));
    }

    function visibleRows() {
        const q = (byId('omSearchInput')?.value || '').trim().toLowerCase();
        return (omState.rows || []).filter((r) => matchesSearch(r, q));
    }

    const OM_OK_TOKEN_STATUSES = new Set(['OK', 'Đã đổi KP', 'Đã đổi Pass', 'Đã đổi KP+Pass', 'Đã dừng']);
    const OM_ALWAYS_OK_STATUSES = new Set(['Đã đổi KP', 'Đã đổi Pass', 'Đã đổi KP+Pass']);
    const OM_NEUTRAL_STATUSES = new Set(['Chờ chạy', 'Chờ worker', 'Chờ đổi KP', 'Chờ đổi Pass', 'Chờ đổi KP+Pass', 'Chờ kiểm tra token', 'Đang chạy', '']);

    function normalizeRowStatusText(r) {
        const raw = String(r?.status || 'Chờ chạy');
        if (r?.oauth2_token && raw === 'Đã dừng') return 'OK';
        return raw;
    }

    function isRowOk(r) {
        const st = normalizeRowStatusText(r);
        return (Boolean(r?.oauth2_token) && OM_OK_TOKEN_STATUSES.has(st)) || OM_ALWAYS_OK_STATUSES.has(st);
    }

    function isRowErr(r) {
        const st = normalizeRowStatusText(r);
        const isRun = Boolean(r?.active_running) || st === 'Đang chạy' || st.startsWith('Đang ');
        return !isRowOk(r) && !isRun && !OM_NEUTRAL_STATUSES.has(st);
    }

    function syncActionButtons() {
        const running = Boolean(omState.job?.running);
        const vis = visibleRows();
        const checkedRows = vis.filter((r) => Boolean(r.checked));
        const hasChecked = checkedRows.length > 0;
        const hasCheckedWithToken = checkedRows.some((r) => Boolean(r.oauth2_token));
        const allChecked = vis.length > 0 && checkedRows.length === vis.length;
        const hasFailed = (omState.rows || []).some((r) => isRowErr(r));

        if (byId('omBtnCheckAll')) byId('omBtnCheckAll').disabled = vis.length === 0 || allChecked;
        if (byId('omBtnUncheckAll')) byId('omBtnUncheckAll').disabled = !hasChecked;
        if (byId('omBtnCopyTikFlow')) byId('omBtnCopyTikFlow').disabled = !hasCheckedWithToken;
        if (byId('omBtnExportTxt')) byId('omBtnExportTxt').disabled = !hasChecked;

        const devSelected = byId('omWorkerSelect')?.value === '__dev__' && omState.dev_available;
        const workerOnline = devSelected || (omState.workers || []).some(worker => worker.id === byId('omWorkerSelect')?.value && worker.online && !worker.revoked);
        if (byId('omBtnStart')) {
            const reason = running ? 'Lượt trước đang chạy. Bấm Dừng Lại để kết thúc.'
                : !hasChecked ? 'Tích chọn ít nhất một mail để chạy.'
                : !workerOnline ? 'Worker máy khách đang Offline. Mở lại file BAT trong máy khách/Sandbox và chờ Online.'
                : '';
            byId('omBtnStart').disabled = running || startPending || !hasChecked;
            byId('omBtnStart').title = reason || 'Chạy các mail đã chọn trên máy khách';
        }
        const secReason = running ? 'Đang có lượt chạy.'
            : !hasChecked ? 'Tích chọn ít nhất một mail ở dưới để chạy.'
            : !workerOnline ? 'Worker máy khách đang Offline. Mở lại file BAT hoặc chọn PC dev.'
            : '';
        [
            ['omBtnChangeRecovery', 'Đổi sang mail khôi phục mới theo hậu tố đã cài đặt'],
            ['omBtnChangePassword', 'Đổi sang mật khẩu mới và tự lấy lại OAuth2'],
            ['omBtnChangeBoth', 'Chạy 1 lượt đổi cả mail khôi phục, mật khẩu và lấy lại OAuth2'],
        ].forEach(([btnId, tip]) => {
            const btn = byId(btnId);
            if (!btn) return;
            btn.disabled = running || startPending || !hasChecked;
            btn.title = secReason || tip;
        });
        if (byId('omBtnStop')) byId('omBtnStop').disabled = !running;
        if (byId('omBtnManualLogin')) byId('omBtnManualLogin').disabled = running || startPending || checkedRows.length !== 1;
        if (byId('omBtnEditMail')) byId('omBtnEditMail').disabled = running || startPending || omState.read_only || checkedRows.length !== 1;
        if (byId('omBtnRetryFailed')) byId('omBtnRetryFailed').disabled = running || startPending || !hasFailed;

        if (byId('omBtnVerifyTokens')) byId('omBtnVerifyTokens').disabled = !hasCheckedWithToken;
        if (byId('omBtnDeleteSelected')) byId('omBtnDeleteSelected').disabled = running || !hasChecked;

        if (byId('omMasterCheck')) {
            byId('omMasterCheck').disabled = vis.length === 0;
            byId('omMasterCheck').checked = allChecked;
        }
    }

    function applySnapshot(snap, syncInputs = false) {
        setMailReadOnly(false);
        omState = snap;
        if (activeMailScope && snap && !snap.read_only) {
            try {
                sessionStorage.setItem('tikflow:mail_cache:' + activeMailScope, JSON.stringify(snap));
            } catch (_) {}
        }
        const workerSelect = byId('omWorkerSelect');
        if (workerSelect && !snap.read_only) {
            const previous = selectedWorkerId || workerSelect.value;
            const workers = (snap.workers || []).map((worker, order) => ({...worker, order})).filter(worker => !worker.revoked && worker.id !== snap.dev_worker_id && Boolean(worker.last_seen))
                .sort((a,b) => Number(b.created_at || 0) - Number(a.created_at || 0) || b.order - a.order);
            const machines = new Map();
            for (const worker of workers) {
                const key = worker.name.trim().toLowerCase();
                if (!machines.has(key) || (worker.online && !machines.get(key).online)) machines.set(key, worker);
            }
            const devices = [...machines.values()];
            workerSelect.innerHTML = '<option value="">Chọn máy chạy</option>' + (snap.dev_available ? '<option value="__dev__">🖥 PC dev (máy chủ)</option>' : '') + devices.map(worker => `<option value="${esc(worker.id)}">${esc(worker.name)} · ${worker.online ? '🟢 Online' : '⚪ Offline'}</option>`).join('');
            workerSelect.title = 'Chọn máy chạy Mail Worker';
            const previousMachine = devices.find(worker => worker.id === previous);
            const previousSession = workers.find(worker => worker.id === previous);
            const onlineReplacement = previousSession && machines.get(previousSession.name.trim().toLowerCase());
            const firstOnline = devices.find(worker => worker.online);
            if (previous === '__dev__' && snap.dev_available) workerSelect.value = '__dev__';
            else if (previousMachine?.online) workerSelect.value = previousMachine.id;
            else if (onlineReplacement?.online) workerSelect.value = onlineReplacement.id;
            else if (firstOnline) workerSelect.value = firstOnline.id;
            else if (snap.dev_available) workerSelect.value = '__dev__';
            else workerSelect.value = previousMachine?.id || '';
            if (Array.isArray(snap.workers)) rememberWorker(workerSelect.value);
            byId('omWorkerStatus').textContent = workerSelect.value === '__dev__'
                ? 'Bấm Bắt Đầu hoặc Đăng nhập tay để mở trình duyệt trên PC dev.'
                : workers.some(worker => worker.id === workerSelect.value && worker.online)
                ? ''
                : 'Chưa kết nối máy chạy. Tải và mở .bat trong máy khách/máy ảo.';
            const hideDevControls = Boolean(snap.dev_available) && workerSelect.value === '__dev__';
            workerSelect.classList.toggle('hidden', hideDevControls);
            byId('omWorkerStatus')?.classList.toggle('hidden', hideDevControls);
        }
        const running = Boolean(snap.job?.running);
        const navBadge = byId('outlookMailNavCount');
        if (navBadge) {
            const total = (snap.rows || []).length;
            navBadge.textContent = String(total);
            navBadge.classList.toggle('hidden', !isMailAllowed() || total === 0);
        }

        // Folder dropdown
        const sel = byId('omFolderSelect');
        if (sel) {
            sel.innerHTML = (snap.folders || ['Default'])
                .map((fn) => `<option value="${esc(fn)}" ${fn === snap.current_folder ? 'selected' : ''}>${esc(fn)}</option>`)
                .join('');
            sel.disabled = Boolean(snap.job?.running);
        }

        if (syncInputs || !settingsInitialized) {
            settingsInitialized = true;
            const st = snap.settings || {};
            if (byId('omSpinThreads')) byId('omSpinThreads').value = st.threads || 3;
            if (byId('omSpinTimeout')) byId('omSpinTimeout').value = st.timeout || 240;
            if (byId('omChkHideBrowser')) byId('omChkHideBrowser').checked = st.show_browser === false;
            if (byId('omProxyInput')) {
                byId('omProxyInput').value = st.proxies_text || '';
                updateInputCounters();
            }
        }
        const stCloud = snap.settings || {};
        const dlgOpen = Boolean(byId('omRecoverySettingsDialog')?.open);
        if (!dlgOpen) {
            if (typeof stCloud.recovery_suffix === 'string') {
                const cloudSuffix = stCloud.recovery_suffix.trim();
                if (validRecoverySuffix.test(cloudSuffix)) {
                    recoverySuffix = cloudSuffix;
                    try { localStorage.setItem(scopedStorageKey(recoverySuffixKey), cloudSuffix); } catch (_) {}
                    if (byId('omRecoveryPreviewSuffix')) byId('omRecoveryPreviewSuffix').value = cloudSuffix;
                }
            }
            if (typeof stCloud.new_password === 'string') {
                const cloudPwd = stCloud.new_password.trim();
                if (!cloudPwd || (cloudPwd.length >= 8 && cloudPwd.length <= 128)) {
                    newPasswordSetting = cloudPwd;
                    try {
                        if (cloudPwd) localStorage.setItem(scopedStorageKey(newPasswordKey), cloudPwd);
                        else localStorage.removeItem(scopedStorageKey(newPasswordKey));
                    } catch (_) {}
                    if (byId('omSettingsNewPassword')) byId('omSettingsNewPassword').value = cloudPwd;
                }
            }
        }

        renderTable();
        renderProgressAndLogs();
        syncActionButtons();
        if (startWorkerOffline && (snap.workers || []).some(worker =>
            worker.id === byId('omWorkerSelect')?.value && worker.online && !worker.revoked)) {
            startWarning = '';
            startWorkerOffline = false;
        }
        showMailConnectionWarning(startWarning || snap.connection_warning || '');
        setMailReadOnly(Boolean(snap.read_only));
        schedulePolling();
    }

    function stopPolling() {
        if (pollTimer) {
            clearTimeout(pollTimer);
            pollTimer = null;
        }
    }

    function isMailWorkspaceVisible() {
        const ws = byId('outlookMailWorkspace');
        return Boolean(ws && !ws.classList.contains('hidden'));
    }

    function schedulePolling() {
        stopPolling();
        if (!isMailAllowed() || !isMailWorkspaceVisible() || document.hidden) return;
        const intervalMs = omState?.job?.running ? 2500 : 30000;
        pollTimer = setTimeout(() => {
            pollTimer = null;
            if (!isMailAllowed() || !isMailWorkspaceVisible() || document.hidden) return;
            refreshState(false);
        }, intervalMs);
    }

    function renderTable() {
        const tbody = byId('omTableBody');
        if (!tbody) return;
        const q = (byId('omSearchInput')?.value || '').trim().toLowerCase();
        byId('omBtnClearSearch')?.classList.toggle('hidden', !q);

        const allRows = omState.rows || [];
        const filtered = allRows.filter((r) => matchesSearch(r, q));
        if (byId('omFilterCount')) {
            byId('omFilterCount').textContent = `Hiển thị: ${filtered.length}/${allRows.length}`;
        }

        if (!filtered.length) {
            tbody.innerHTML = `<tr><td colspan="10" class="py-14 text-center text-slate-500 font-sans">${
                allRows.length ? 'Không tìm thấy dòng nào khớp từ khóa lọc.' : 'Chưa có tài khoản nào trong thư mục này. Dán danh sách bên trái rồi bấm <b>Nạp vào Bảng</b>.'
            }</td></tr>`;
            syncActionButtons();
            return;
        }

        tbody.innerHTML = filtered.map((r, idx) => {
            const inboxLoading = loadingInboxIds.has(r.row_id);
            const stText = inboxLoading ? 'Đang quét hộp thư…' : normalizeRowStatusText(r);
            const isOk = !inboxLoading && isRowOk(r);
            const isRun = Boolean(r.active_running) || stText === 'Đang chạy' || stText.startsWith('Đang ');
            const isErr = !inboxLoading && !isOk && !isRun && !OM_NEUTRAL_STATUSES.has(stText);
            let rowBg = idx % 2 === 0 ? 'bg-[#13151a]' : 'bg-[#171a20]';
            let statusCls = 'text-slate-400 font-semibold';
            if (isRun) {
                rowBg = 'bg-[#172b46]';
                statusCls = 'text-yellow-300 font-extrabold';
            } else if (isOk) {
                rowBg = 'bg-[#144524]';
                statusCls = 'text-emerald-400 font-extrabold';
            } else if (isErr) {
                rowBg = 'bg-[#3f1920]';
                statusCls = 'text-rose-400 font-extrabold';
            }

            const tokShort = r.oauth2_token ? `${r.oauth2_token.slice(0, 24)}...` : '—';
            const codeLoading = loadingCodeIds.has(r.row_id);
            const hasToken = Boolean(r.oauth2_token);

            const nowLocal = new Date();
            const todayKey = `${nowLocal.getFullYear()}-${String(nowLocal.getMonth() + 1).padStart(2, '0')}-${String(nowLocal.getDate()).padStart(2, '0')}`;
            const displayCode = (r.last_code && String(r.last_code_date || '') === todayKey) ? r.last_code : '';
            const displayCodeInfo = displayCode ? (r.last_code_info || '') : '';
            return `
                <tr class="${rowBg} hover:brightness-110 transition" data-rid="${esc(r.row_id)}">
                    <td class="px-2 py-2 text-center border-r border-slate-800/60">
                        <input type="checkbox" class="om-row-chk rounded bg-slate-900 cursor-pointer" data-rid="${esc(r.row_id)}" ${r.checked ? 'checked' : ''}>
                    </td>
                    <td class="px-2 py-2 text-center text-slate-300 border-r border-slate-800/60">${idx + 1}</td>
                    <td class="px-2.5 py-2 text-center text-slate-100 border-r border-slate-800/60 cursor-pointer truncate" data-tip="Bấm để copy Email: ${esc(r.email)}" data-copy="${esc(r.email)}" data-label="Email">${esc(r.email)}</td>
                    <td class="px-2.5 py-2 text-center text-slate-200 border-r border-slate-800/60 cursor-pointer truncate" data-tip="Bấm để copy Password" data-copy="${esc(r.password)}" data-label="Password">${esc(r.password)}</td>
                    <td class="px-2.5 py-2 text-center text-slate-200 border-r border-slate-800/60">
                        <div class="truncate ${r.recovery_email ? 'cursor-pointer' : ''}" ${r.recovery_email ? `data-tip="Bấm để copy Mail khôi phục: ${esc(r.recovery_email)}" data-copy="${esc(r.recovery_email)}" data-label="RecoverEmail"` : ''}>${esc(r.recovery_email || '—')}</div>
                    </td>
                    <td class="px-2.5 py-2 text-center text-slate-300 border-r border-slate-800/60 ${r.proxy && r.ip_display ? 'cursor-pointer' : ''} truncate" ${r.proxy && r.ip_display ? `data-tip="Bấm để copy Proxy/IP: ${esc(r.ip_display)}" data-copy="${esc(r.proxy)}" data-label="Proxy"` : ''}>${esc((r.proxy && r.ip_display) || '—')}</td>
                    <td class="px-2.5 py-2 text-center text-cyan-200 border-r border-slate-800/60 ${hasToken ? 'cursor-pointer' : ''} truncate" ${hasToken ? `data-tip="Bấm để copy OAuth2Token" data-copy="${esc(r.oauth2_token)}" data-label="OAuth2Token"` : ''}>${esc(tokShort)}</td>
                    <td class="px-2 py-2 text-center border-r border-slate-800/60 ${displayCode ? 'cursor-pointer text-yellow-300' : 'text-slate-500'} font-extrabold"
                        ${displayCode ? `data-tip="${esc(displayCodeInfo ? displayCodeInfo + ' (Bấm để Copy)' : 'Bấm để Copy Code')}" data-copy="${esc(displayCode)}" data-label="Code ${esc(displayCode)}"` : ''}>${esc(displayCode || '—')}</td>
                    <td class="px-2 py-1.5 text-center border-r border-slate-800/60 whitespace-nowrap">
                        <div class="inline-flex items-center justify-center gap-1">
                            <button type="button" class="om-btn-code px-2 py-1 rounded bg-sky-600 hover:bg-sky-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed text-white font-sans font-bold text-[11px] transition"
                                data-tip="Đọc nhanh mã OTP mới nhất từ hộp thư" data-rid="${esc(r.row_id)}" ${!hasToken || codeLoading ? 'disabled' : ''}>${codeLoading ? 'Đọc...' : 'Lấy Code'}</button>
                            <button type="button" class="om-btn-inbox w-7 h-[25px] inline-flex items-center justify-center rounded bg-slate-800 hover:bg-slate-700 border border-slate-600/80 disabled:opacity-35 disabled:cursor-not-allowed text-cyan-300 hover:text-white text-xs transition"
                                data-tip="${inboxLoading ? 'Đang quét hộp thư…' : 'Xem 15 thư gần nhất trong hộp thư'}" aria-label="Xem 15 thư gần nhất trong hộp thư" aria-busy="${inboxLoading}" data-rid="${esc(r.row_id)}" ${!hasToken || inboxLoading ? 'disabled' : ''}><i class="fa-solid ${inboxLoading ? 'fa-spinner animate-spin' : 'fa-envelopes-bulk'}" aria-hidden="true"></i></button>
                        </div>
                    </td>
                    <td class="px-2 py-2 text-center font-sans ${statusCls} truncate">${esc(stText)}</td>
                </tr>
            `;
        }).join('');
        syncActionButtons();
    }

    function renderProgressAndLogs() {
        const allRows = omState.rows || [];
        const job = omState.job || {};
        let pct = 0;
        if (job.running && job.total > 0) {
            pct = Math.round((job.done * 100) / job.total);
            byId('omSummaryLabel').textContent = `Đang chạy ${job.done}/${job.total} — OK: ${job.ok_count} | Lỗi: ${job.err_count}`;
        } else {
            const okN = allRows.filter((r) => isRowOk(r)).length;
            const errN = allRows.filter((r) => isRowErr(r)).length;
            pct = allRows.length > 0 ? Math.round((okN * 100) / allRows.length) : 0;
            byId('omSummaryLabel').textContent = `Tổng: ${allRows.length} — OK: ${okN} | Lỗi: ${errN}`;
        }
        if (byId('omProgressBar')) byId('omProgressBar').style.width = `${pct}%`;
        if (byId('omProgressText')) byId('omProgressText').textContent = `${pct}%`;

        const logs = omState.logs || [];
        const newestSeq = logs.length ? logs[logs.length - 1].seq : '';
        const logBox = byId('omLogConsole');
        if (logBox && newestSeq !== lastLogSeq) {
            lastLogSeq = newestSeq;
            logBox.innerHTML = logs.map((l) => {
                let col = 'text-white';
                if (l.kind === 'ok') col = 'text-emerald-400 font-semibold';
                else if (l.kind === 'err') col = 'text-rose-400';
                else if (l.kind === 'summary') col = 'text-sky-400 font-semibold';
                else if (l.kind === 'code') col = 'text-yellow-300 font-semibold';
                const fmtTxt = String(l.text || '').replace(/^([•✓✗]\s*[^:]+:\s*)(\S)/u, (_, p1, ch) => p1 + ch.toUpperCase());
                return `<div><span class="text-white">[${esc(l.timestamp ? new Date(l.timestamp * 1000).toLocaleTimeString("vi-VN", {timeZone:"Asia/Ho_Chi_Minh",hour12:false}) : l.time)}]</span> <span class="${col}">${esc(fmtTxt)}</span></div>`;
            }).join('');
            if (followNewestMailLog && logBox.clientHeight) logBox.scrollTop = logBox.scrollHeight;
        }
    }

    function updateInputCounters() {
        const mLines = (byId('omMailInput')?.value || '').split(/\r?\n/).filter((l) => l.trim() && l.includes('@'));
        const pLines = (byId('omProxyInput')?.value || '').split(/\r?\n/).filter((l) => l.trim());
        if (byId('omInputMailCount')) byId('omInputMailCount').textContent = String(mLines.length);
        if (byId('omInputProxyCount')) byId('omInputProxyCount').textContent = `${pLines.length} proxy`;
    }

    function currentSettingsPayload() {
        return {
            threads: Number(byId('omSpinThreads')?.value || 3),
            timeout: Number(byId('omSpinTimeout')?.value || 240),
            proxies_text: byId('omProxyInput')?.value || '',
            show_browser: !Boolean(byId('omChkHideBrowser')?.checked),
        };
    }

    async function refreshState(syncInputs = false) {
        if (!isMailAllowed()) {
            document.documentElement.classList.remove('studio-booting');
            return;
        }
        if (importPending || editMailPending) {
            schedulePolling();
            return;
        }
        const revision = importRevision;
        const headers = authHeaders();
        try {
            const snap = await omApi('state');
            if (revision === importRevision && !editMailPending) applySnapshot(snap, syncInputs);
        } catch (err) {
            if (isSameMailSession(headers)) showMailConnectionWarning('Không tải được Quản Lý Mail: ' + err.message);
        } finally {
            if (window.IS_STUDIO_ROUTE) {
                window.markStudioBootReady?.('mail');
                if (isMailWorkspaceVisible()) window.markStudioBootReady?.('activeTab');
            }
            schedulePolling();
        }
    }

    function showMailConnectionWarning(message) {
        byId('omConnectionWarningText').textContent = message;
        byId('omConnectionWarning').classList.toggle('hidden', !message);
    }

    function setMailReadOnly(readOnly) {
        byId('outlookMailWorkspace')?.querySelectorAll('button,input,textarea,select').forEach(control => {
            if (['omRetryConnection','omSearchInput','omRecoverySettingsOpen','omRecoverySettingsClose','omRecoveryPreviewSuffix','omRecoveryPreviewSave'].includes(control.id)) return;
            if (readOnly) {
                control.dataset.omReadonlyDisabled = control.disabled ? '1' : '0';
                control.disabled = true;
            } else if ('omReadonlyDisabled' in control.dataset) {
                control.disabled = control.dataset.omReadonlyDisabled === '1';
                delete control.dataset.omReadonlyDisabled;
            }
        });
    }
    byId('omRetryConnection')?.addEventListener('click', () => refreshState(false));

    async function triggerGetCode(rowIds, autoCopySingle = false) {
        if (!rowIds.length) return;
        rowIds.forEach((id) => loadingCodeIds.add(id));
        renderTable();
        try {
            const snap = await omApi('get-code', { row_ids: rowIds });
            rowIds.forEach((id) => loadingCodeIds.delete(id));
            applySnapshot(snap, false);
            if (autoCopySingle && snap.single_code) {
                copyText(snap.single_code, `Code [${snap.single_code}]`);
            } else if (autoCopySingle && !snap.single_code) {
                toast('Chưa tìm thấy mã số mới trong hộp thư.');
            }
        } catch (err) {
            rowIds.forEach((id) => loadingCodeIds.delete(id));
            renderTable();
            toast('Lỗi đọc Code: ' + err.message);
        }
    }

    async function openInboxModal(rowId) {
        const pending = loadingInboxIds;
        if (!rowId || pending.has(rowId)) return;
        pending.add(rowId);
        renderTable();
        try {
            const data = await omApi('messages', { row_id: rowId });
            if (pending !== loadingInboxIds) return;
            const modal = byId('omMailboxModal');
            const listEl = byId('omModalMsgList');
            const bodyEl = byId('omModalMsgBody');
            byId('omModalTitle').textContent = `Hộp thư OAuth2 — ${data.email} (${(data.messages || []).length} thư gần nhất)`;
            const msgs = data.messages || [];
            if (!msgs.length) {
                listEl.innerHTML = `<div class="p-6 text-xs text-slate-500 text-center">Hộp thư trống (0 thư).</div>`;
                bodyEl.textContent = 'Không có thư nào trong Inbox hoặc Junk.';
            } else {
                listEl.innerHTML = msgs.map((m, idx) => `
                    <button type="button" class="om-msg-item w-full text-left px-3.5 py-2.5 hover:bg-slate-800/80 transition ${idx === 0 ? 'bg-slate-800' : ''}" data-idx="${idx}">
                        <div class="flex items-center justify-between text-[11px] text-sky-400 font-bold">
                            <span>[${esc(m.folder)}]</span><span>${esc(m.age)}</span>
                        </div>
                        <div class="text-xs font-bold text-slate-100 truncate mt-0.5">${esc(m.sender)}</div>
                        <div class="text-[11px] text-slate-400 truncate">${esc(m.subject)}</div>
                    </button>
                `).join('');
                const showMsg = (i) => {
                    const m = msgs[i];
                    if (!m) return;
                    bodyEl.textContent = `Từ: ${m.sender}\nTiêu đề: ${m.subject}\nThời gian: ${m.received_at}\n${'-'.repeat(58)}\n\n${m.body}`;
                };
                showMsg(0);
                listEl.querySelectorAll('.om-msg-item').forEach((btn) => {
                    btn.onclick = () => {
                        listEl.querySelectorAll('.om-msg-item').forEach((b) => b.classList.remove('bg-slate-800'));
                        btn.classList.add('bg-slate-800');
                        showMsg(Number(btn.dataset.idx));
                    };
                });
            }
            modal.classList.remove('hidden');
        } catch (err) {
            if (pending === loadingInboxIds) toast('Lỗi mở hộp thư: ' + err.message);
        } finally {
            pending.delete(rowId);
            if (pending === loadingInboxIds) renderTable();
        }
    }

    // Bind UI events
    async function runSecurityUpdate(mode) {
        if (!isMailAllowed()) return;
        const wantRec = mode === 'change_recovery' || mode === 'change_both';
        const wantPwd = mode === 'change_password' || mode === 'change_both';
        const selected = visibleRows().filter((row) => row.checked);
        if (!selected.length) return toast('Tích chọn ít nhất một tài khoản để chạy.');
        if (wantRec && !recoverySuffix) {
            toast('Điền hậu tố email khôi phục trong Cài đặt trước.');
            byId('omRecoverySettingsOpen').click();
            return;
        }
        if (wantPwd && (!newPasswordSetting || newPasswordSetting.length < 8)) {
            toast('Điền mật khẩu mới (ít nhất 8 ký tự) trong Cài đặt trước.');
            byId('omRecoverySettingsOpen').click();
            return;
        }
        const targetIds = [];
        for (const row of selected) {
            let needRec = false;
            if (wantRec) {
                const address = previewRecoveryAddress(row.email, recoverySuffix);
                if (!address) return toast(`Tên tài khoản ${row.email} và hậu tố tạo thành địa chỉ không hợp lệ.`);
                needRec = address !== String(row.recovery_email || '').trim().toLowerCase();
            }
            const needPwd = wantPwd && (newPasswordSetting !== String(row.password || ''));
            if (needRec || needPwd) targetIds.push(row.row_id);
        }
        if (!targetIds.length) {
            return toast('Các tài khoản đã chọn đều đã dùng sẵn thông tin mới này rồi.');
        }
        if (!requireOnlineWorker()) return;
        startPending = true; syncActionButtons();
        const modeLabel = mode === 'change_recovery' ? 'đổi mail KP' : mode === 'change_password' ? 'đổi mật khẩu + OAuth2' : 'đổi mail KP + mật khẩu';
        try {
            const isDev = byId('omWorkerSelect').value === '__dev__';
            if (isDev) toast(`Đang mở trình duyệt ${modeLabel} trên PC dev…`);
            const workerId = isDev ? '__dev__' : byId('omWorkerSelect').value;
            const snap = await omApi('start', {
                mode,
                is_dev: isDev,
                row_ids: targetIds,
                recovery_suffix: wantRec ? recoverySuffix : '',
                new_password: wantPwd ? newPasswordSetting : '',
                settings: currentSettingsPayload(),
                worker_id: workerId,
            });
            const mistookOAuth = (snap.rows || []).some((r) => targetIds.includes(r.row_id) && r.status === 'Chờ worker');
            if (mistookOAuth) {
                await omApi('stop', {}).catch(() => {});
                throw new Error('Server Render chưa cập nhật code mới; đã tự hủy để tránh chạy nhầm sang OAuth.');
            }
            applySnapshot(snap, false);
            toast(isDev
                ? `Đã bắt đầu ${modeLabel} cho ${targetIds.length} mail trên PC dev.`
                : `Đã gửi lệnh ${modeLabel} cho ${targetIds.length} mail đến máy khách.`);
        } catch (err) {
            toast(err.message);
        } finally {
            startPending = false; syncActionButtons();
        }
    }
    const editMailDialog = byId('omEditMailDialog');
    const editMailForm = byId('omEditMailForm');
    let editMailTarget = null;
    byId('omBtnEditMail')?.addEventListener('click', () => {
        const selected = visibleRows().filter((row) => row.checked);
        if (selected.length !== 1 || omState.job?.running || omState.read_only) return;
        const row = selected[0];
        editMailTarget = { row_id: row.row_id, folder: omState.current_folder, scope: activeMailScope };
        for (const input of editMailForm.querySelectorAll('[data-mail-field]')) {
            input.value = row[input.dataset.mailField] || '';
        }
        byId('omEditMailError').classList.add('hidden');
        editMailDialog.showModal();
    });
    byId('omEditMailCancel')?.addEventListener('click', () => editMailDialog.close());
    editMailDialog?.addEventListener('close', () => {
        editMailTarget = null;
        for (const input of editMailForm.querySelectorAll('[data-mail-field]')) input.value = '';
    });
    byId('omEditMailSave')?.addEventListener('click', async (event) => {
        if (editMailPending) return;
        if (!editMailTarget || editMailTarget.scope !== activeMailScope) {
            editMailDialog.close();
            return;
        }
        const target = editMailTarget;
        const save = event.currentTarget;
        const error = byId('omEditMailError');
        const inputs = Array.from(editMailForm.querySelectorAll('[data-mail-field]'));
        if (inputs.some(input => !input.reportValidity())) return;
        const fields = Object.fromEntries(inputs.map(input => [input.dataset.mailField, input.value]));
        fields.proxy = String(fields.proxy || '').trim();
        editMailPending = true;
        ++importRevision;
        save.disabled = true;
        error.classList.add('hidden');
        try {
            const snap = await omApi('rows', { action: 'edit', row_id: target.row_id, folder: target.folder, ...fields });
            const savedRow = (snap.rows || []).find((row) => row.row_id === target.row_id);
            if (!fields.proxy && (!savedRow || String(savedRow.proxy || '').trim())) {
                throw new Error('Máy chủ chưa xác nhận đã xóa Proxy của dòng này.');
            }
            applySnapshot(snap);
            if (editMailTarget === target) editMailDialog.close();
            toast('Đã lưu thông tin tài khoản.');
        } catch (err) {
            if (editMailTarget === target) {
                error.textContent = err.message;
                error.classList.remove('hidden');
            }
        } finally {
            editMailPending = false;
            save.disabled = false;
            schedulePolling();
        }
    });
    byId('omBtnChangeRecovery')?.addEventListener('click', () => runSecurityUpdate('change_recovery'));
    byId('omBtnChangePassword')?.addEventListener('click', () => runSecurityUpdate('change_password'));
    byId('omBtnChangeBoth')?.addEventListener('click', () => runSecurityUpdate('change_both'));
    byId('omRecoverySettingsOpen')?.addEventListener('click', () => {
        if (!isMailAllowed()) return;
        const dialog = byId('omRecoverySettingsDialog');
        byId('omRecoveryPreviewSuffix').value = recoverySuffix;
        if (byId('omSettingsNewPassword')) byId('omSettingsNewPassword').value = newPasswordSetting;
        if (!dialog.open) dialog.showModal();
    });
    byId('omRecoverySettingsClose')?.addEventListener('click', () => byId('omRecoverySettingsDialog').close());
    byId('omRecoveryPreviewForm')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!isMailAllowed()) return;
        const input = byId('omRecoveryPreviewSuffix');
        const pwdInput = byId('omSettingsNewPassword');
        const saveBtn = byId('omRecoveryPreviewSave');
        const suffix = input.value.trim();
        const pwd = (pwdInput?.value || '').trim();
        if (!validRecoverySuffix.test(suffix)) return toast('Hậu tố chỉ dùng chữ, số, dấu chấm, gạch ngang hoặc gạch dưới.');
        if (pwd && (pwd.length < 8 || pwd.length > 128)) return toast('Mật khẩu mới cần dài từ 8 đến 128 ký tự.');
        if (saveBtn) saveBtn.disabled = true;
        try {
            await omApi('settings', { recovery_suffix: suffix, new_password: pwd });
        } catch (err) {
            if (saveBtn) saveBtn.disabled = false;
            return toast(err?.message || 'Không lưu được cài đặt lên Cloud.');
        } finally {
            if (saveBtn) saveBtn.disabled = false;
        }
        try {
            localStorage.setItem(scopedStorageKey(recoverySuffixKey), suffix);
            if (pwd) localStorage.setItem(scopedStorageKey(newPasswordKey), pwd);
            else localStorage.removeItem(scopedStorageKey(newPasswordKey));
        } catch (_) {}
        input.value = recoverySuffix = suffix;
        if (pwdInput) pwdInput.value = newPasswordSetting = pwd;
        byId('omRecoverySettingsDialog').close();
        toast('Đã lưu cài đặt mail KP & mật khẩu mới lên Cloud.');
    });
    byId('omMailInput')?.addEventListener('input', updateInputCounters);
    byId('omProxyInput')?.addEventListener('input', (event) => {
        updateInputCounters();
        if (!event.currentTarget.value.trim()) {
            omApi('settings', { proxies_text: '' }).catch((err) => toast(err.message));
        }
    });
    byId('omBtnClearMailInput')?.addEventListener('click', () => {
        byId('omMailInput').value = '';
        updateInputCounters();
    });
    byId('omSearchInput')?.addEventListener('input', renderTable);
    byId('omBtnClearSearch')?.addEventListener('click', () => {
        byId('omSearchInput').value = '';
        renderTable();
    });

    byId('omBtnImportMails')?.addEventListener('click', async () => {
        if (importPending) return;
        const button = byId('omBtnImportMails');
        const input = byId('omMailInput');
        const raw = input.value;
        if (!raw.trim()) return toast('Hãy dán địa chỉ mail vào ô bên trái.');
        const folder = omState.current_folder;
        const existingIds = new Set((omState.rows || []).map(row => row.row_id));
        const label = button.textContent;
        importPending = true;
        const revision = ++importRevision;
        button.disabled = true;
        button.textContent = 'Đang nạp…';
        button.setAttribute('aria-busy', 'true');
        try {
            const snap = await omApi('rows', { action: 'import', raw_text: raw, settings: currentSettingsPayload() });
            if (input.value === raw) input.value = '';
            updateInputCounters();
            const added = snap.current_folder === folder
                ? (snap.rows || []).filter(row => !existingIds.has(row.row_id))
                : [];
            const newest = added[added.length - 1];
            const search = byId('omSearchInput');
            if (newest && search && !matchesSearch(newest, search.value.trim().toLowerCase())) search.value = '';
            applySnapshot(snap, false);
            const tableScroll = byId('omTableScroll');
            if (newest && tableScroll) tableScroll.scrollTop = tableScroll.scrollHeight;
            toast('✅ Đã nạp danh sách mail vào bảng!');
        } catch (err) {
            toast(err.message);
        } finally {
            if (revision === importRevision) {
                importPending = false;
                button.textContent = label;
                button.removeAttribute('aria-busy');
                button.disabled = Boolean(omState.read_only);
            }
        }
    });

    byId('omBtnApplyProxy')?.addEventListener('click', async () => {
        try {
            const snap = await omApi('rows', { action: 'apply_proxies', proxies_text: byId('omProxyInput').value });
            applySnapshot(snap, false);
            toast('✅ Đã cập nhật Proxy cho bảng!');
        } catch (err) {
            toast(err.message);
        }
    });

    ['omSpinThreads', 'omSpinTimeout', 'omChkHideBrowser'].forEach((id) => {
        byId(id)?.addEventListener('change', () => {
            omApi('settings', currentSettingsPayload()).catch(() => {});
        });
    });

    byId('omFolderSelect')?.addEventListener('change', async (ev) => {
        try {
            const snap = await omApi('folder', { action: 'switch', name: ev.target.value });
            applySnapshot(snap, false);
        } catch (err) {
            toast(err.message);
        }
    });

    byId('omBtnFolderAdd')?.addEventListener('click', async () => {
        const name = prompt('Nhập tên thư mục mới:');
        if (!name || !name.trim()) return;
        try {
            const snap = await omApi('folder', { action: 'add', name: name.trim() });
            applySnapshot(snap, false);
        } catch (err) {
            toast(err.message);
        }
    });

    byId('omBtnFolderRename')?.addEventListener('click', async () => {
        const nextName = prompt('Đổi tên thư mục hiện tại thành:', omState.current_folder);
        if (!nextName || !nextName.trim() || nextName.trim() === omState.current_folder) return;
        try {
            const snap = await omApi('folder', { action: 'rename', name: omState.current_folder, new_name: nextName.trim() });
            applySnapshot(snap, false);
        } catch (err) {
            toast(err.message);
        }
    });

    byId('omBtnFolderDel')?.addEventListener('click', async () => {
        if (!confirm(`Xóa thư mục "${omState.current_folder}" (${(omState.rows || []).length} mail)?`)) return;
        try {
            const snap = await omApi('folder', { action: 'delete', name: omState.current_folder });
            applySnapshot(snap, false);
        } catch (err) {
            toast(err.message);
        }
    });

    byId('omBtnCheckAll')?.addEventListener('click', async () => {
        const ids = visibleRows().map((r) => r.row_id);
        if (!ids.length) return;
        const snap = await omApi('rows', { action: 'set_checked', row_ids: ids, checked: true });
        applySnapshot(snap, false);
    });

    byId('omBtnUncheckAll')?.addEventListener('click', async () => {
        const ids = visibleRows().map((r) => r.row_id);
        if (!ids.length) return;
        const snap = await omApi('rows', { action: 'set_checked', row_ids: ids, checked: false });
        applySnapshot(snap, false);
    });

    byId('omMasterCheck')?.addEventListener('change', async (ev) => {
        const ids = visibleRows().map((r) => r.row_id);
        if (!ids.length) return;
        const snap = await omApi('rows', { action: 'set_checked', row_ids: ids, checked: ev.target.checked });
        applySnapshot(snap, false);
    });

    byId('omBtnCopyTikFlow')?.addEventListener('click', () => {
        const okRows = visibleRows().filter((r) => r.checked && r.oauth2_token);
        if (!okRows.length) return toast('Hãy tích chọn dòng đã có OAuth2Token để copy.');
        const lines = okRows.map((r) => `${r.email}|${r.password}|${r.oauth2_token}|${r.client_id}`);
        copyText(lines.join('\n'), `${lines.length} dòng chuẩn TikFlow`);
    });

    byId('omBtnExportTxt')?.addEventListener('click', () => {
        const selRows = visibleRows().filter((r) => r.checked);
        if (!selRows.length) return toast('Hãy tích chọn ít nhất 1 dòng để xuất TXT.');
        const lines = selRows.map((r) => (
            r.oauth2_token
                ? `${r.email}|${r.password}|${r.recovery_email || ''}|${r.oauth2_token}|${r.client_id}`
                : `${r.email}|${r.password}${r.recovery_email ? '|' + r.recovery_email : ''}`
        ));
        const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${omState.current_folder}_outlook_oauth2.txt`;
        a.click();
        URL.revokeObjectURL(a.href);
    });

    async function startLogin(manual = false) {
        if (startPending) return;
        const checkedIds = visibleRows().filter((r) => r.checked).map((r) => r.row_id);
        if (manual && checkedIds.length !== 1) { toast('Tích chọn đúng một mail để đăng nhập tay.'); return; }
        if (!checkedIds.length) { toast('Tích chọn ít nhất một mail trong bảng để chạy.'); return; }
        if (!requireOnlineWorker()) return;
        const button = byId(manual ? 'omBtnManualLogin' : 'omBtnStart');
        const label = button.textContent;
        const selectedWorker = byId('omWorkerSelect').value;
        startPending = true;
        startWarning = '';
        startWorkerOffline = false;
        showMailConnectionWarning('');
        button.textContent = 'Đang kết nối…';
        syncActionButtons();
        try {
            const isDev = selectedWorker === '__dev__';
            if (isDev) toast('Đang chuẩn bị trình duyệt trên PC dev…');
            const worker = isDev ? await omApi('dev-worker/ensure', {})
                : (omState.workers || []).find(w => w.id === selectedWorker);
            if (manual && !worker?.progressive_oauth) {
                throw new Error(isDev ? 'PC dev chưa phản hồi với phiên bản hỗ trợ đăng nhập tay.' : 'Tải và mở BAT Mail Worker mới trên máy khách để đăng nhập tay.');
            }
            const workerId = isDev ? worker.worker_id : worker?.id;
            button.textContent = 'Đang gửi lệnh…';
            const effectiveSuffix = (
                recoverySuffix
                || (activeMailScope ? localStorage.getItem(scopedStorageKey(recoverySuffixKey)) : '')
                || byId('omRecoveryPreviewSuffix')?.value
                || ''
            ).trim();
            const snap = await omApi('start', {
                mode: manual ? 'progressive_oauth' : 'ids',
                row_ids: checkedIds,
                settings: currentSettingsPayload(),
                worker_id: workerId,
                recovery_suffix: effectiveSuffix,
            });
            applySnapshot(snap, false);
            toast(manual ? 'Worker sẽ tự điền từ bảng và chờ bạn nhập phần còn thiếu trong cửa sổ Microsoft.'
                : (isDev ? 'Đã bắt đầu chạy trên PC dev.' : 'Đã gửi lệnh chạy đến máy khách đã chọn.'));
        } catch (err) {
            startWarning = err.message;
            startWorkerOffline = err.code === 'mail_worker_offline' || err.message.includes('Chọn worker đang online');
            showMailConnectionWarning(startWarning);
            toast(err.message);
            if (startWorkerOffline) await refreshState();
        }
        finally {
            button.textContent = label;
            startPending = false;
            syncActionButtons();
        }
    }
    byId('omBtnStart')?.addEventListener('click', () => startLogin());
    byId('omBtnManualLogin')?.addEventListener('click', () => startLogin(true));
    byId('omWorkerSelect')?.addEventListener('change', () => {
        startWarning = '';
        startWorkerOffline = false;
        rememberWorker(byId('omWorkerSelect').value);
        syncActionButtons();
    });
    byId('omDownloadWorker')?.addEventListener('click', async () => {
        if (!isMailAllowed()) return;
        const button = byId('omDownloadWorker');
        button.disabled = true;
        try {
            const headers = authHeaders();
            const response = await fetch('/api/outlook-oauth/worker/download', {method:'POST', headers, body:'{}', cache:'no-store'});
            if (!isSameMailSession(headers)) return;
            if (!response.ok) throw Error((await response.json()).error || 'Không tải được worker.');
            const file = await response.blob();
            if (!isSameMailSession(headers)) return;
            const url = URL.createObjectURL(file);
            const link = document.createElement('a');
            link.href = url; link.download = 'TikFlow_Mail_Worker_Setup.bat'; link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            await refreshState(false);
            toast('Chạy bộ cài một lần trên máy khách. Mail Worker sẽ hiện dưới khay và tự mở khi đăng nhập Windows.');
        } catch (error) { toast(error.message); }
        finally { button.disabled = false; }
    });
    byId('omBtnStop')?.addEventListener('click', async () => {
        try {
            const snap = await omApi('stop', {});
            applySnapshot(snap, false);
        } catch (err) {
            toast(err.message);
        }
    });

    byId('omBtnRetryFailed')?.addEventListener('click', async () => {
        if (!requireOnlineWorker()) return;
        startPending = true; syncActionButtons();
        try {
            const workerId = byId('omWorkerSelect').value === '__dev__' ? (await omApi('dev-worker/ensure', {})).worker_id : byId('omWorkerSelect').value;
            const snap = await omApi('start', { mode: 'retry_failed', settings: currentSettingsPayload(), worker_id: workerId });
            applySnapshot(snap, false);
        } catch (err) {
            toast(err.message);
        }
        finally { startPending = false; syncActionButtons(); }
    });

    byId('omBtnVerifyTokens')?.addEventListener('click', async () => {
        const targetIds = visibleRows().filter((r) => r.checked && r.oauth2_token).map((r) => r.row_id);
        if (!targetIds.length) return toast('Hãy tích chọn dòng có OAuth2Token để kiểm tra.');
        try {
            toast(`🔍 Đang kiểm tra ${targetIds.length} OAuth2 Token...`);
            const snap = await omApi('verify-tokens', { row_ids: targetIds });
            applySnapshot(snap, false);
            toast('✅ Đã kiểm tra xong trạng thái OAuth2 Token!');
        } catch (err) {
            toast(err.message);
        }
    });

    byId('omBtnDeleteSelected')?.addEventListener('click', async () => {
        const ids = visibleRows().filter((r) => r.checked).map((r) => r.row_id);
        if (!ids.length) return toast('Hãy tích chọn các dòng muốn xóa.');
        if (!confirm(`Xóa ${ids.length} dòng đã chọn khỏi thư mục "${omState.current_folder}"?`)) return;
        try {
            const snap = await omApi('rows', { action: 'delete', row_ids: ids });
            applySnapshot(snap, false);
        } catch (err) {
            toast(err.message);
        }
    });

    byId('omTableBody')?.addEventListener('change', (ev) => {
        const chk = ev.target.closest('.om-row-chk');
        if (!chk) return;
        const rid = chk.dataset.rid;
        const row = (omState.rows || []).find((x) => x.row_id === rid);
        if (row) row.checked = chk.checked;
        syncActionButtons();
        omApi('rows', { action: 'set_checked', row_ids: [rid], checked: chk.checked }).catch(() => {});
    });

    byId('omTableBody')?.addEventListener('click', (ev) => {
        const codeBtn = ev.target.closest('.om-btn-code');
        if (codeBtn) {
            triggerGetCode([codeBtn.dataset.rid], true);
            return;
        }
        const inboxBtn = ev.target.closest('.om-btn-inbox');
        if (inboxBtn) {
            openInboxModal(inboxBtn.dataset.rid);
            return;
        }
        const copyCell = ev.target.closest('[data-copy]');
        if (copyCell && copyCell.dataset.copy) {
            copyText(copyCell.dataset.copy, copyCell.dataset.label || 'nội dung');
        }
    });

    function resetMailWorkspace(scope) {
        stopPolling();
        if (editMailDialog?.open) editMailDialog.close();
        activeMailScope = scope;
        selectedWorkerId = '';
        recoverySuffix = '';
        newPasswordSetting = '';
        startPending = false;
        startWarning = '';
        startWorkerOffline = false;
        if (importPending) {
            importPending = false;
            importRevision++;
            const button = byId('omBtnImportMails');
            button.textContent = 'Nạp vào Bảng';
            button.removeAttribute('aria-busy');
            button.disabled = false;
        }
        loadingCodeIds.clear();
        loadingInboxIds = new Set();
        lastLogSeq = null;
        followNewestMailLog = true;
        for (const id of ['omMailInput', 'omSearchInput', 'omRecoveryPreviewSuffix', 'omSettingsNewPassword', 'omWorkerSelect']) {
            if (byId(id)) byId(id).value = '';
        }
        byId('omRecoverySettingsDialog')?.close();
        byId('omMailboxModal')?.classList.add('hidden');
        for (const id of ['omModalTitle', 'omModalMsgList', 'omModalMsgBody']) byId(id)?.replaceChildren();
        applySnapshot(emptyMailState(), true);
        if (!scope) return;
        try {
            const suffix = localStorage.getItem(scopedStorageKey(recoverySuffixKey)) || '';
            if (validRecoverySuffix.test(suffix)) recoverySuffix = suffix;
            const savedPwd = localStorage.getItem(scopedStorageKey(newPasswordKey)) || '';
            if (savedPwd.length >= 8 && savedPwd.length <= 128) newPasswordSetting = savedPwd;
            selectedWorkerId = localStorage.getItem(scopedStorageKey(selectedWorkerKey)) || '';
        } catch (_) {}
    }

    byId('omLogConsole')?.addEventListener('scroll', (event) => {
        const box = event.currentTarget;
        if (box.clientHeight) {
            followNewestMailLog = box.scrollHeight - box.scrollTop - box.clientHeight <= 24;
        }
    });

    window.loadOutlookMailWorkspace = () => {
        if (!isMailAllowed()) return;
        if (!omState && activeMailScope) {
            try {
                const raw = sessionStorage.getItem('tikflow:mail_cache:' + activeMailScope);
                if (raw) {
                    const cached = JSON.parse(raw);
                    if (cached) {
                        applySnapshot(cached, false);
                        window.markStudioBootReady?.('mail');
                        if (isMailWorkspaceVisible()) window.markStudioBootReady?.('activeTab');
                    }
                }
            } catch (_) {}
        }
        requestAnimationFrame(() => {
            const box = byId('omLogConsole');
            if (followNewestMailLog && box?.clientHeight) box.scrollTop = box.scrollHeight;
        });
        refreshState(false);
    };

    window.syncOutlookMailTabVisibility = () => {
        const scope = currentMailScope();
        if (scope !== activeMailScope) resetMailWorkspace(scope);
        const allowed = Boolean(window.IS_STUDIO_ROUTE) && isMailAllowed();
        const btn = byId('tabMainOutlookMail');
        const ws = byId('outlookMailWorkspace');
        if (btn) btn.classList.toggle('hidden', !allowed);
        if (!allowed) {
            if (ws) ws.classList.add('hidden');
            stopPolling();
        } else {
            if (!omState && activeMailScope) {
                try {
                    const raw = sessionStorage.getItem('tikflow:mail_cache:' + activeMailScope);
                    if (raw) {
                        const cached = JSON.parse(raw);
                        if (cached) {
                            applySnapshot(cached, false);
                            window.markStudioBootReady?.('mail');
                            if (isMailWorkspaceVisible()) window.markStudioBootReady?.('activeTab');
                        }
                    }
                } catch (_) {}
            }
            refreshState(true);
        }
    };

    window.addEventListener('storage', (event) => {
        if (event.key !== 'tikflow_vip_token' || !activeMailScope) return;
        resetMailWorkspace('');
        byId('tabMainOutlookMail')?.classList.add('hidden');
        if (isMailWorkspaceVisible()) window.switchMainWorkspaceTab('checker');
        byId('outlookMailWorkspace')?.classList.add('hidden');
    });

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            stopPolling();
            return;
        }
        if (isMailAllowed() && isMailWorkspaceVisible()) {
            refreshState(false);
        }
    });

    window.tikflowSyncMailRows = async function (items, sourceLabel = 'Upload TikTok') {
        if (!activeMailScope && currentMailScope()) window.syncOutlookMailTabVisibility();
        if (!isMailAllowed() || !Array.isArray(items) || !items.length) return { synced: 0 };
        const lines = [];
        for (const it of items) {
            const email = String(it?.email || '').trim();
            if (!email || !email.includes('@')) continue;
            const parts = [email, String(it.password || '').trim()];
            const tok = String(it.oauth2_token || '').trim();
            const cid = String(it.client_id || '').trim();
            const rec = String(it.recovery_email || '').trim();
            if (tok) parts.push(tok);
            if (cid) parts.push(cid);
            if (rec) parts.push(rec);
            lines.push(parts.join('|'));
        }
        if (!lines.length) return { synced: 0 };
        const snap = await omApi('rows', {
            action: 'import',
            raw_text: lines.join('\n'),
            dedup_all_folders: true,
            sync_source: sourceLabel,
        });
        if (snap && Array.isArray(snap.rows)) {
            applySnapshot(snap, false);
        }
        return { synced: lines.length };
    };

    window.tikflowLookupMailOAuth = async function (emails) {
        if (!activeMailScope && currentMailScope()) window.syncOutlookMailTabVisibility();
        if (!isMailAllowed() || !Array.isArray(emails) || !emails.length) return {};
        const clean = Array.from(new Set(
            emails.map((e) => String(e || '').trim()).filter((e) => e && e.includes('@'))
        ));
        if (!clean.length) return {};
        const wanted = new Set(clean.map((e) => e.toLowerCase()));
        try {
            const res = await omApi('rows', { action: 'lookup', emails: clean });
            if (res && res.matches && typeof res.matches === 'object') {
                return res.matches;
            }
        } catch (_) {}
        const fallback = {};
        const curRows = Array.isArray(omState?.rows) ? omState.rows : [];
        const curFolder = String(omState?.current_folder || 'Default');
        for (const r of curRows) {
            const em = String(r?.email || '').trim();
            const key = em.toLowerCase();
            if (!key || !wanted.has(key)) continue;
            const tok = String(r?.oauth2_token || '').trim();
            if (fallback[key]?.oauth2_token && !tok) continue;
            fallback[key] = {
                email: em,
                password: String(r?.password || '').trim(),
                recovery_email: String(r?.recovery_email || '').trim(),
                oauth2_token: tok,
                client_id: String(r?.client_id || '').trim(),
                folder: curFolder,
                status: String(r?.status || '').trim(),
            };
        }
        return fallback;
    };

    // Initial sync after DOM/auth ready
    setTimeout(() => window.syncOutlookMailTabVisibility(), 120);
})();
