// Danh sách Render dự phòng theo thứ tự ưu tiên (cái trên lỗi 502/503/504 sẽ tự nhảy xuống cái dưới)
const BACKUP_ORIGINS = [
  "https://tiktok-dedup-web-8o59.onrender.com",
  "https://tiktok-dedup-web.onrender.com",
];

function isUnavailableStatus(status) {
  return status === 530 || status === 502 || status === 503 || status === 504 || status >= 520;
}

export default {
  async fetch(request, env, ctx) {
    const inUrl = new URL(request.url);
    const method = request.method.toUpperCase();
    const hasBody = !["GET", "HEAD"].includes(method);
    const bodyBuffer = hasBody ? await request.arrayBuffer() : null;

    // 1. Khi truy cập qua tên miền chính checktiktok.site -> ưu tiên máy tính PC trước
    if (!inUrl.hostname.endsWith(".workers.dev")) {
      try {
        const primaryReq = new Request(request.url, {
          method,
          headers: request.headers,
          body: bodyBuffer ? bodyBuffer.slice(0) : null,
          redirect: "manual",
        });
        const primaryRes = await fetch(primaryReq);
        if (!isUnavailableStatus(primaryRes.status)) {
          const outHeaders = new Headers(primaryRes.headers);
          outHeaders.set("X-Served-By", "PC-Primary");
          return new Response(primaryRes.body, {
            status: primaryRes.status,
            statusText: primaryRes.statusText,
            headers: outHeaders,
          });
        }
      } catch (err) {}
    }

    // 2. Khi máy tính TẮT -> thử lần lượt từng Render trong BACKUP_ORIGINS
    let lastRes = null;
    for (let i = 0; i < BACKUP_ORIGINS.length; i++) {
      const origin = BACKUP_ORIGINS[i];
      try {
        const backupUrl = new URL(inUrl.pathname + inUrl.search, origin);
        const fwdHeaders = new Headers(request.headers);
        fwdHeaders.delete("host");
        const clientIp = request.headers.get("cf-connecting-ip");
        if (clientIp) fwdHeaders.set("x-forwarded-for", clientIp);

        const backupReq = new Request(backupUrl.toString(), {
          method,
          headers: fwdHeaders,
          body: bodyBuffer ? bodyBuffer.slice(0) : null,
          redirect: "manual",
        });
        const backupRes = await fetch(backupReq);
        lastRes = backupRes;

        if (!isUnavailableStatus(backupRes.status) || i === BACKUP_ORIGINS.length - 1) {
          const resHeaders = new Headers(backupRes.headers);
          resHeaders.set("X-Served-By", `Render-Backup-${i + 1}`);
          return new Response(backupRes.body, {
            status: backupRes.status,
            statusText: backupRes.statusText,
            headers: resHeaders,
          });
        }
      } catch (err) {}
    }

    if (lastRes) return lastRes;
    return new Response("All backup servers are currently unavailable.", { status: 503 });
  },

  // 3. Tự động gõ nhẹ mỗi 10 phút giữ Render ưu tiên thức 24/7 (nếu Render 1 lỗi thì tự gõ sang Render 2)
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      for (const origin of BACKUP_ORIGINS) {
        try {
          const res = await fetch(`${origin}/api/tunnel`);
          if (!isUnavailableStatus(res.status)) break;
        } catch (err) {}
      }
    })());
  },
};
