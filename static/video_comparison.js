(() => {
    const timezone = 'Asia/Ho_Chi_Minh';
    const dateFormat = new Intl.DateTimeFormat('vi-VN', {
        timeZone: timezone, day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    let request = null;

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

    function renderCard(card, video) {
        const username = video.username || 'Chưa xác định được tài khoản';
        card.querySelector('[data-compare-user]').textContent = video.username ? '@' + username : username;
        card.querySelector('[data-compare-date]').textContent = video.time
            ? dateFormat.format(video.time.seconds * 1000) + (video.time.inferred ? ' · theo ID video' : '')
            : 'Chưa xác định giờ đăng';
        card.querySelector('[data-compare-desc]').textContent = video.desc || 'Chưa có mô tả video';
        const image = card.querySelector('img');
        image.hidden = true;
        card.querySelector('[data-compare-placeholder]').hidden = false;
        image.removeAttribute('src');
        if (/^https:\/\//i.test(video.cover || '')) {
            const src = typeof getProxiedImage === 'function' ? getProxiedImage(video.cover, 'Video', '') : video.cover;
            image.onload = () => {
                image.hidden = false;
                card.querySelector('[data-compare-placeholder]').hidden = true;
            };
            image.src = src;
        }
        const link = card.querySelector('a');
        link.hidden = !video.link;
        if (video.link) link.href = video.link;
        else link.removeAttribute('href');
    }

    const compareDialog = document.getElementById('videoComparisonDialog');
    if (!compareDialog) return;
    const cardTemplate = document.getElementById('videoComparisonCard');
    const cards = compareDialog.querySelector('[data-compare-cards]');
    for (const name of ['Video đang quét', 'Video trùng']) {
        const card = cardTemplate.content.cloneNode(true);
        card.querySelector('[data-compare-side]').textContent = name;
        cards.appendChild(card);
    }
    compareDialog.addEventListener('close', () => {
        request?.abort();
        request = null;
    });
    compareDialog.addEventListener('click', event => {
        if (event.target === compareDialog) compareDialog.close();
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
            const winner = difference > 0 ? right : left;
            status.textContent = difference === null ? 'Chưa đủ giờ đăng để xác định video đăng trước.'
                : difference === 0 ? 'Hai video có cùng thời điểm đăng.'
                : (winner.username ? '@' + winner.username : difference > 0 ? 'Video trùng' : 'Video đang quét')
                    + ' đăng trước · ' + dateFormat.format(winner.time.seconds * 1000)
                    + ' (giờ Việt Nam' + (winner.time.inferred ? ', theo ID video' : '') + ')';
            leftCard.querySelector('[data-compare-earlier]').hidden = !(difference < 0);
            rightCard.querySelector('[data-compare-earlier]').hidden = !(difference > 0);
        }

        request?.abort();
        const controller = new AbortController();
        request = controller;
        loading.hidden = true;
        draw();
        if (!compareDialog.open) compareDialog.showModal();
        if (right.username && right.cover && right.desc && right.time && !right.time.inferred) return;

        loading.hidden = false;
        try {
            const response = await fetch('/api/video-comparison/origin/' + origin.id +
                '?handle=' + encodeURIComponent(origin.handle), {signal: controller.signal});
            if (!response.ok) return;
            const info = await response.json();
            if (controller.signal.aborted) return;
            if (info.username && /^[A-Za-z0-9._]{1,32}$/.test(info.username)) {
                right.username = info.username;
                right.link = 'https://www.tiktok.com/@' + info.username + '/video/' + origin.id;
            }
            if (info.create_time) right.time = videoTime(info.create_time, origin.id) || right.time;
            right.cover ||= info.cover_url;
            right.desc ||= info.desc;
            draw();
        } catch {
            // Keep the comparison from the scan when public metadata cannot be loaded.
        } finally {
            if (request === controller) loading.hidden = true;
        }
    }

    document.addEventListener('click', event => {
        const button = event.target.closest('[data-video-compare]');
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        void openComparison(JSON.parse(button.dataset.videoCompare));
    }, true);
})();
