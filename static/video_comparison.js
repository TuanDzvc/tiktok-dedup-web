(() => {
    const timezone = 'Asia/Ho_Chi_Minh';
    const dateFormat = new Intl.DateTimeFormat('vi-VN', {
        timeZone: timezone, day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    let request = null;
    const origins = new Map();
    const coverPreloads = new Map();
    const preloadQueue = [];
    let activePreloads = 0;

    function videoLink(value) {
        try {
            const url = new URL(value);
            if (url.protocol !== 'https:' || !['www.tiktok.com', 'tiktok.com'].includes(url.hostname)) return null;
            const match = url.pathname.match(/^\/@([a-z0-9._]+)\/video\/([0-9]{18,20})\/?$/i);
            return match ? {url: url.href, handle: match[1], id: match[2]} : null;
        } catch {
            return null;
        }
    }

    function videoTime(timestamp, id) {
        const minimum = Date.UTC(2016, 0, 1) / 1000;
        const maximum = Date.now() / 1000 + 86400;
        const exact = Number(timestamp);
        if (exact >= minimum && exact <= maximum) return {seconds: exact, inferred: false};
        if (!/^[0-9]{18,20}$/.test(id)) return null;
        const seconds = Number(BigInt(id) >> 32n);
        return seconds >= minimum && seconds <= maximum ? {seconds, inferred: true} : null;
    }

    function postingGap(seconds) {
        const total = Math.round(Math.abs(seconds));
        const days = Math.floor(total / 86400);
        const hours = Math.floor(total % 86400 / 3600);
        const minutes = Math.floor(total % 3600 / 60);
        return [
            days && `${days} ngày`,
            hours && `${hours} giờ`,
            `${minutes} phút`,
            `${total % 60} giây`,
        ].filter(Boolean).join(' ');
    }

    function coverSource(cover) {
        if (!/^https:\/\//i.test(cover || '')) return '';
        return typeof getProxiedImage === 'function' ? getProxiedImage(cover, 'Video', null) : cover;
    }

    function preloadCover(cover) {
        const src = coverSource(cover);
        if (!src || coverPreloads.has(src)) return;
        const image = new Image();
        image.referrerPolicy = 'no-referrer';
        image.fetchPriority = 'low';
        image.onerror = () => coverPreloads.delete(src);
        coverPreloads.set(src, image);
        image.src = src;
        if (coverPreloads.size > 100) coverPreloads.delete(coverPreloads.keys().next().value);
    }

    function runPreloads() {
        while (activePreloads < 3 && preloadQueue.length) {
            const entry = preloadQueue.shift();
            activePreloads++;
            const url = '/api/video-comparison/origin/' + entry.origin.id + '?handle=' + encodeURIComponent(entry.origin.handle);
            fetch(url, {signal: AbortSignal.timeout(25000)})
                .then(async response => response.ok ? response.json() : {})
                .catch(() => ({}))
                .then(value => {
                    const info = value && typeof value === 'object' ? value : {};
                    entry.info = info;
                    entry.until = Date.now() + (info.cover_url ? 300000 : 30000);
                    preloadCover(info.cover_url);
                    entry.resolve(info);
                })
                .finally(() => {
                    activePreloads--;
                    runPreloads();
                });
        }
    }

    function getOrigin(origin, priority = false) {
        let entry = origins.get(origin.id);
        if (!entry || entry.until <= Date.now()) {
            entry = {origin, until: Infinity};
            entry.promise = new Promise(resolve => { entry.resolve = resolve; });
            origins.set(origin.id, entry);
            preloadQueue.push(entry);
        }
        if (priority) {
            const index = preloadQueue.indexOf(entry);
            if (index > 0) preloadQueue.unshift(preloadQueue.splice(index, 1)[0]);
        }
        runPreloads();
        if (origins.size > 100) {
            const old = [...origins].find(([id, value]) => id !== origin.id && value.info);
            if (old) origins.delete(old[0]);
        }
        return entry;
    }

    function needsOrigin(data, origin) {
        return !data.match?.cover_url || !data.match?.desc || !data.match?.create_time ||
            (!data.sameChannel && origin.handle === 'tiktok');
    }

    function preloadComparison(button) {
        if (!button.isConnected || !button.dataset.videoCompare) return;
        const data = JSON.parse(button.dataset.videoCompare);
        const origin = videoLink(data.origin_url);
        if (!origin) return;
        preloadCover(data.video.cover_url);
        preloadCover(data.match?.cover_url);
        if (needsOrigin(data, origin)) getOrigin(origin);
    }

    function renderCard(card, video) {
        const username = video.username || 'Chưa xác định được tài khoản';
        const usernameLabel = card.querySelector('[data-compare-user]');
        usernameLabel.textContent = video.username ? '@' + username : username;
        usernameLabel.title = usernameLabel.textContent;
        const channel = card.querySelector('[data-compare-channel]');
        channel.hidden = !video.username || !/^[A-Za-z0-9._]{1,32}$/.test(username);
        if (!channel.hidden) {
            channel.href = 'https://www.tiktok.com/@' + username;
        } else {
            channel.removeAttribute('href');
        }
        const checkChannel = card.querySelector('[data-compare-check-channel]');
        if (checkChannel) {
            checkChannel.hidden = channel.hidden;
            checkChannel.dataset.username = channel.hidden ? '' : username;
        }
        const date = card.querySelector('[data-compare-date]');
        date.textContent = video.time
            ? dateFormat.format(video.time.seconds * 1000) + (video.time.inferred ? ' · theo ID video' : '')
            : 'Chưa xác định giờ đăng';
        if (video.time) date.dateTime = new Date(video.time.seconds * 1000).toISOString();
        else date.removeAttribute('datetime');
        const caption = card.querySelector('[data-compare-desc]');
        const unavailableMessage = video.unavailable ? 'Video này đã bị xóa hoặc ẩn, không thể xem trên TikTok.' : '';
        caption.textContent = unavailableMessage || video.desc || 'Chưa có mô tả video';
        caption.title = unavailableMessage || video.desc || '';
        const image = card.querySelector('img');
        const placeholder = card.querySelector('[data-compare-placeholder]');
        placeholder.textContent = video.unavailable ? 'Video hiện không khả dụng' : 'Chưa có ảnh bìa';
        placeholder.classList.toggle('text-rose-300', Boolean(video.unavailable));
        placeholder.classList.toggle('font-bold', Boolean(video.unavailable));
        placeholder.classList.toggle('text-slate-400', !video.unavailable);
        const src = video.unavailable ? '' : coverSource(video.cover);
        if (src !== (image.getAttribute('src') || '')) {
            image.onload = null;
            image.hidden = true;
            placeholder.hidden = false;
            if (src) {
                image.onload = () => {
                    image.hidden = false;
                    placeholder.hidden = true;
                };
                image.src = src;
                if (image.complete && image.naturalWidth) image.onload();
            } else {
                image.removeAttribute('src');
            }
        }
        const link = card.querySelector('[data-compare-video-link]');
        link.hidden = !video.link && !video.unavailable;
        if (video.unavailable) {
            link.removeAttribute('href');
            link.setAttribute('aria-disabled', 'true');
        } else {
            link.removeAttribute('aria-disabled');
            if (video.link) link.href = video.link;
            else link.removeAttribute('href');
        }
    }

    const compareDialog = document.getElementById('videoComparisonDialog');
    if (!compareDialog) return;
    const cardTemplate = document.getElementById('videoComparisonCard');
    const cards = compareDialog.querySelector('[data-compare-cards]');
    for (const [name, ownVideo] of [['Video đang quét kênh', true], ['Video trùng kênh', false]]) {
        const card = cardTemplate.content.cloneNode(true);
        card.querySelector('[data-compare-side]').textContent = name;
        card.querySelector('[data-compare-own]').hidden = !ownVideo;
        if (ownVideo) card.querySelector('[data-compare-check-channel]').remove();
        cards.appendChild(card);
    }
    cards.lastElementChild.classList.remove('bg-slate-900', 'border-slate-700');
    cards.lastElementChild.classList.add('bg-[#2b1c28]', 'border-rose-900');
    compareDialog.addEventListener('close', () => {
        request = null;
    });
    compareDialog.addEventListener('click', event => {
        if (event.target === compareDialog) compareDialog.close();
        const checkChannel = event.target.closest('[data-compare-check-channel]');
        if (!checkChannel) return;
        const username = checkChannel.dataset.username;
        if (!/^[A-Za-z0-9._]{1,32}$/.test(username)) return;
        document.getElementById('channelInput').value = '@' + username;
        compareDialog.close();
        void handleCheck();
    });

    async function openComparison(data) {
        const origin = videoLink(data.origin_url);
        if (!origin) return;
        const link = videoLink(data.video.share_url);
        const left = {
            username: data.username || (link?.handle !== 'tiktok' ? link?.handle : '') || '',
            time: videoTime(data.video.create_time, data.video.aweme_id || data.video.id || link?.id || ''),
            cover: data.video.cover_url,
            desc: data.video.desc,
            link: link?.url,
        };
        const right = {
            username: data.sameChannel ? left.username : (origin.handle === 'tiktok' ? '' : origin.handle),
            time: videoTime(data.match?.create_time, origin.id),
            cover: data.match?.cover_url,
            desc: data.match?.desc,
            link: origin.url,
        };
        const [leftCard, rightCard] = compareDialog.querySelectorAll('[data-compare-card]');
        const status = compareDialog.querySelector('[data-compare-order]');
        const loading = compareDialog.querySelector('[data-compare-loading]');
        function draw() {
            renderCard(leftCard, left);
            renderCard(rightCard, right);
            const difference = left.time && right.time ? left.time.seconds - right.time.seconds : null;
            if (!difference) {
                status.textContent = difference === null ? 'Chưa đủ giờ đăng để xác định video đăng trước.'
                    : 'Hai video có cùng thời điểm đăng.';
            } else {
                const matchedChannel = [];
                if (right.username) {
                    const username = document.createElement('span');
                    username.className = 'font-extrabold text-yellow-300';
                    username.textContent = '@' + right.username;
                    matchedChannel.push(' (', username, ')');
                }
                const gap = document.createElement('span');
                gap.className = 'inline-block rounded-md border border-amber-500 bg-amber-950 px-2 py-0.5 font-mono font-extrabold text-amber-200';
                gap.textContent = postingGap(difference);
                if (difference > 0) {
                    status.replaceChildren('Video trùng', ...matchedChannel, ' đăng trước video của bạn: ', gap);
                } else {
                    status.replaceChildren('Video của bạn đăng trước video trùng', ...matchedChannel, ': ', gap);
                }
            }
            leftCard.querySelector('[data-compare-earlier]').hidden = !(difference < 0);
            rightCard.querySelector('[data-compare-earlier]').hidden = !(difference > 0);
            for (const [card, earlier] of [[leftCard, difference < 0], [rightCard, difference > 0]]) {
                const date = card.querySelector('[data-compare-date]');
                for (const name of ['border-amber-500', 'bg-amber-950', 'text-amber-200']) date.classList.toggle(name, earlier);
                for (const name of ['border-cyan-700', 'bg-sky-950', 'text-cyan-200']) date.classList.toggle(name, !earlier);
            }
        }

        function applyOrigin(info) {
            right.unavailable = info.unavailable === true;
            if (info.username && /^[A-Za-z0-9._]{1,32}$/.test(info.username)) {
                right.username = info.username;
                right.link = 'https://www.tiktok.com/@' + info.username + '/video/' + origin.id;
            }
            if (info.create_time) right.time = videoTime(info.create_time, origin.id) || right.time;
            right.cover ||= info.cover_url;
            right.desc ||= info.desc;
        }

        const entry = getOrigin(origin, true);
        const current = {};
        request = current;
        loading.hidden = Boolean(entry.info);
        if (entry.info) applyOrigin(entry.info);
        draw();
        if (!compareDialog.open) compareDialog.showModal();
        if (!entry.info) {
            const info = await entry.promise;
            if (request !== current) return;
            applyOrigin(info);
            draw();
            loading.hidden = true;
        }
    }

    const buttonSelector = 'button[data-video-compare]';
    const prefill = root => {
        if (root.matches(buttonSelector)) preloadComparison(root);
        root.querySelectorAll(buttonSelector).forEach(preloadComparison);
    };
    prefill(document.body);
    new MutationObserver(records => {
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (node.nodeType === Node.ELEMENT_NODE) prefill(node);
            }
        }
    }).observe(document.body, {childList: true, subtree: true});

    document.addEventListener('click', event => {
        const button = event.target.closest('[data-video-compare]');
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        void openComparison(JSON.parse(button.dataset.videoCompare));
    }, true);
})();
