// Danh sách server dự phòng theo thứ tự ưu tiên (hỗ trợ cả Hugging Face Private Space *.hf.space lẫn Render)
// Khi dùng Hugging Face Private Space: thêm biến bí mật HF_SPACE_TOKEN (hf_...) trong Cloudflare Worker -> Settings -> Variables and Secrets
const BACKUP_ORIGINS = [
  // Thay hoặc thêm link Hugging Face Private Space của bạn lên đầu, ví dụ:
  // "https://tuandzvc-checktiktok.hf.space",
  "https://tiktok-dedup-web-8o59.onrender.com",
];

function isUnavailableStatus(status) {
  return status === 530 || status === 502 || status === 503 || status === 504 || status >= 520;
}

function attachPrivateCloudAuth(origin, fwdHeaders, env) {
  const hfToken = String(env?.HF_SPACE_TOKEN || "").trim();
  if (!hfToken || !String(origin || "").toLowerCase().includes(".hf.space")) return;
  const userAuth = fwdHeaders.get("authorization");
  if (userAuth && !userAuth.toLowerCase().startsWith("bearer hf_")) {
    fwdHeaders.set("x-tikflow-auth", userAuth);
  }
  fwdHeaders.set("authorization", `Bearer ${hfToken}`);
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

    // 2. Khi máy tính TẮT -> thử lần lượt từng server trong BACKUP_ORIGINS
    let lastRes = null;
    for (let i = 0; i < BACKUP_ORIGINS.length; i++) {
      const origin = BACKUP_ORIGINS[i];
      try {
        const backupUrl = new URL(inUrl.pathname + inUrl.search, origin);
        const fwdHeaders = new Headers(request.headers);
        fwdHeaders.delete("host");
        const clientIp = request.headers.get("cf-connecting-ip");
        if (clientIp) fwdHeaders.set("x-forwarded-for", clientIp);
        attachPrivateCloudAuth(origin, fwdHeaders, env);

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
          resHeaders.set("X-Served-By", origin.includes(".hf.space") ? `HF-Backup-${i + 1}` : `Render-Backup-${i + 1}`);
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

  // 3. Tự động gõ nhẹ mỗi 10 phút giữ Server Cloud (HF Space / Render) thức 24/7
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      for (const origin of BACKUP_ORIGINS) {
        try {
          const pingHeaders = new Headers();
          attachPrivateCloudAuth(origin, pingHeaders, env);
          const res = await fetch(`${origin}/api/tunnel`, { headers: pingHeaders });
          if (!isUnavailableStatus(res.status)) break;
        } catch (err) {}
      }
    })());
  },
};
