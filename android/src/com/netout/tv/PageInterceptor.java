package com.netout.tv;

import android.content.res.AssetManager;
import android.net.Uri;
import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Network layer of the app, called from WebViewClient.shouldInterceptRequest (background threads).
 *
 *  1. Ad / tracker domains            → empty response (AdBlocker)
 *  2. /__tvapp__/tv.js, tv.css         → served from assets (tv.js gets a per-session config prefix)
 *  3. /serviceworker.js                → 404 (a service worker could bypass the TV layer)
 *  4. Oversized images (images.downsample) → smaller versions (full-size 4K backdrops stall TV boxes)
 *  5. Top-level site HTML  → fetched here, viewport pinned to 1280 CSS px and the TV layer
 *                                        injected as the first thing in <head>
 *  Everything else                    → null (WebView loads it normally, with its own cache)
 */
final class PageInterceptor {
    private static final String TAG = "NetOutIntercept";
    static final int LAYOUT_WIDTH = 1280; // CSS px the site is laid out at (its desktop layout)

    private static final Pattern VIEWPORT_META =
            Pattern.compile("<meta[^>]+name\\s*=\\s*[\"']viewport[\"'][^>]*>", Pattern.CASE_INSENSITIVE);
    private static final Pattern HEAD_OPEN = Pattern.compile("<head[^>]*>", Pattern.CASE_INSENSITIVE);

    interface ConfigSource {
        /** JSON object literal for window.__TV_CFG. */
        String tvConfigJson();
        /** Initial page scale so 1280 CSS px exactly fill the screen width. */
        float pageScale();
        String userAgent();
    }

    private final AssetManager assets;
    private final AdBlocker adBlocker;
    private final ConfigSource config;
    private final java.io.File pageCacheDir;
    private final java.util.concurrent.atomic.AtomicBoolean refreshing = new java.util.concurrent.atomic.AtomicBoolean();
    private static final long PAGE_CACHE_MAX_AGE_MS = 3L * 24 * 3600 * 1000;
    private volatile byte[] tvJs, tvCss;

    PageInterceptor(AssetManager assets, AdBlocker adBlocker, ConfigSource config, java.io.File cacheDir) {
        this.pageCacheDir = new java.io.File(cacheDir, "pages");
        //noinspection ResultOfMethodCallIgnored
        this.pageCacheDir.mkdirs();
        this.assets = assets;
        this.adBlocker = adBlocker;
        this.config = config;
    }

    WebResourceResponse intercept(WebResourceRequest req) {
        Uri uri = req.getUrl();
        String scheme = uri.getScheme();
        if (scheme == null || !(scheme.equals("http") || scheme.equals("https"))) return null;
        String host = uri.getHost();
        if (host == null) return null;

        if (adBlocker.isBlocked(host)) return empty(200);

        String path0 = uri.getPath() == null ? "/" : uri.getPath();
        if (!req.isForMainFrame() && adBlocker.isAdLoader(host, path0, header(req, "Referer"))) return empty(200);
        // TV layer assets, on the site itself and inside player iframes (frame-mode config there).
        if (path0.startsWith("/__tvapp__/")) return asset(path0.substring("/__tvapp__/".length()), host.equals(SiteConfig.HOST));

        // Video player iframes (vidrift, vidout, …): inject the TV layer so the remote can drive the
        // player's own controls (play/pause, seek, server, audio, subtitles).
        if (!req.isForMainFrame() && "GET".equalsIgnoreCase(req.getMethod()) && isPlayerDocument(req, host, path0)) {
            try {
                WebResourceResponse r = fetchFramePage(req);
                if (r != null) return r;
            } catch (Exception e) {
                Log.w(TAG, "frame fetch failed, WebView loads it untouched: " + e);
            }
            return null;
        }

        if (host.equals(SiteConfig.HOST)) {
            String path = path0;
            for (String sw : SiteConfig.SERVICE_WORKER_ROUTES) if (path.equals(sw)) return empty(404);
            // Bot-check (Anubis) endpoints are single-use: only the WebView may request them.
            if (path.startsWith("/.within.website/")) return null;
            if (req.isForMainFrame() && "GET".equalsIgnoreCase(req.getMethod())) {
                try {
                    return fetchSitePage(req);
                } catch (Exception e) {
                    Log.w(TAG, "page fetch failed, falling back to WebView: " + e);
                    return null; // WebView retries itself; tv.js is then injected from onPageFinished
                }
            }
            return null;
        }

        if (host.equals(SiteConfig.DOWNSAMPLE_HOST) && uri.getPath() != null && uri.getPath().startsWith(SiteConfig.DOWNSAMPLE_FROM)) {
            String file = uri.getPath().substring(SiteConfig.DOWNSAMPLE_FROM.length());
            String size = file.toLowerCase(Locale.ROOT).endsWith(".png") ? SiteConfig.DOWNSAMPLE_PNG : SiteConfig.DOWNSAMPLE_OTHER;
            try {
                return fetchPassThrough("https://" + SiteConfig.DOWNSAMPLE_HOST + SiteConfig.DOWNSAMPLE_TO + size + "/" + file, req);
            } catch (Exception e) {
                return null;
            }
        }
        return null;
    }

    // ------------------------------------------------------------------

    private static final String[] NEVER_FRAME = { "youtube", "google", "gstatic", "doubleclick", "facebook", "twitter", "recaptcha", "hcaptcha", "cloudflare" };
    private static final String[] PLAYER_HOSTS = { "vidrift.net", "vidout.pages.dev", "rpmvid.com", "rpmplay.me", "vidy.st" };
    private static final Pattern ASSET_EXT = Pattern.compile(".*\\.(js|css|json|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|m3u8|ts|m4s|mp4|vtt|srt|txt|xml)$", Pattern.CASE_INSENSITIVE);

    private static String header(WebResourceRequest req, String name) {
        for (Map.Entry<String, String> e : req.getRequestHeaders().entrySet()) if (e.getKey().equalsIgnoreCase(name)) return e.getValue();
        return null;
    }

    /** A sub-frame HTML document that is (very likely) a video player. */
    private static boolean isPlayerDocument(WebResourceRequest req, String host, String path) {
        String h = host.toLowerCase(Locale.ROOT);
        for (String n : NEVER_FRAME) if (h.contains(n)) return false;
        if (ASSET_EXT.matcher(path).matches()) return false;
        String accept = null;
        for (Map.Entry<String, String> e : req.getRequestHeaders().entrySet()) {
            if (e.getKey().equalsIgnoreCase("Accept")) { accept = e.getValue(); break; }
        }
        if (accept != null) return accept.contains("text/html");
        for (String p : PLAYER_HOSTS) if (h.equals(p) || h.endsWith("." + p)) return true;
        return false;
    }

    private WebResourceResponse fetchFramePage(WebResourceRequest req) throws Exception {
        String url = req.getUrl().toString();
        HttpURLConnection c = open(url, req);
        c.setInstanceFollowRedirects(false);
        String cookies = CookieManager.getInstance().getCookie(url);
        if (cookies != null) c.setRequestProperty("Cookie", cookies);
        c.setRequestProperty("Sec-Fetch-Dest", "iframe");
        c.setRequestProperty("Sec-Fetch-Mode", "navigate");
        int code = c.getResponseCode();
        storeCookies(url, c);
        String ct = c.getContentType();
        if (code != 200 || ct == null || !ct.toLowerCase(Locale.ROOT).contains("text/html")) {
            c.disconnect();
            return null;
        }
        String html;
        try (InputStream in = c.getInputStream()) {
            html = new String(readAll(in), StandardCharsets.UTF_8);
        }
        String inject = "<link rel=\"stylesheet\" href=\"/__tvapp__/tv.css\"><script src=\"/__tvapp__/tv.js\"></script>";
        Matcher m = HEAD_OPEN.matcher(html);
        html = m.find() ? html.substring(0, m.end()) + inject + html.substring(m.end()) : inject + html;
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        for (String hk : new String[]{"Content-Security-Policy", "Permissions-Policy"}) {
            String v = c.getHeaderField(hk);
            if (v != null) headers.put(hk, v);
        }
        return new WebResourceResponse("text/html", "utf-8", 200, "OK", headers,
                new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8)));
    }

    /**
     * Site pages are served stale-while-revalidate: the last copy of the page (raw HTML, rewritten on
     * every serve) opens instantly, and a fresh copy is fetched in the background for next time.
     * A reload (Cache-Control: no-cache / max-age=0 from WebView) always goes to the network.
     */
    private WebResourceResponse fetchSitePage(WebResourceRequest req) throws Exception {
        String path = req.getUrl().getPath() == null ? "/" : req.getUrl().getPath();
        java.io.File cached = new java.io.File(pageCacheDir, "p" + (SiteConfig.HOST + path).replaceAll("[^A-Za-z0-9]", "_") + ".html");
        boolean reload = false;
        for (Map.Entry<String, String> h : req.getRequestHeaders().entrySet()) {
            if (h.getKey().equalsIgnoreCase("Cache-Control") && (h.getValue().contains("no-cache") || h.getValue().contains("max-age=0"))) reload = true;
            if (h.getKey().equalsIgnoreCase("Pragma") && h.getValue().contains("no-cache")) reload = true;
        }
        if (!reload && cached.isFile() && System.currentTimeMillis() - cached.lastModified() < PAGE_CACHE_MAX_AGE_MS) {
            String html = new String(readFile(cached), StandardCharsets.UTF_8);
            refreshInBackground(req, cached);
            return htmlResponse(rewriteHtml(html), null);
        }
        return fetchSitePageNetwork(req, cached);
    }

    private void refreshInBackground(final WebResourceRequest req, final java.io.File cached) {
        if (!refreshing.compareAndSet(false, true)) return;
        Thread t = new Thread(() -> {
            try { fetchSitePageNetwork(req, cached); } catch (Exception e) { Log.d(TAG, "background refresh failed: " + e); }
            finally { refreshing.set(false); }
        }, "page-refresh");
        t.setPriority(Thread.MIN_PRIORITY);
        t.start();
    }

    private static byte[] readFile(java.io.File f) throws java.io.IOException {
        try (InputStream in = new java.io.FileInputStream(f)) { return readAll(in); }
    }

    private static WebResourceResponse htmlResponse(String html, String csp) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        if (csp != null) headers.put("Content-Security-Policy", csp);
        return new WebResourceResponse("text/html", "utf-8", 200, "OK", headers,
                new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8)));
    }

    private WebResourceResponse fetchSitePageNetwork(WebResourceRequest req, java.io.File cached) throws Exception {
        String url = req.getUrl().toString();
        HttpURLConnection c = open(url, req);
        c.setInstanceFollowRedirects(false);
        String cookies = CookieManager.getInstance().getCookie(url);
        if (cookies != null) c.setRequestProperty("Cookie", cookies);
        int code = c.getResponseCode();
        storeCookies(url, c);
        String ct = c.getContentType();
        if (code != 200 || ct == null || !ct.toLowerCase(Locale.ROOT).contains("text/html")) {
            c.disconnect();
            return null; // redirects, errors, non-HTML: let WebView handle them natively
        }
        byte[] raw;
        try (InputStream in = c.getInputStream()) {
            raw = readAll(in);
        }
        // A bot-check interstitial (Anubis) is single-use: caching it would replay a stale challenge.
        if (raw.length > 1000 && !new String(raw, StandardCharsets.UTF_8).contains("/.within.website/")) {
            try {
                java.io.File tmp = new java.io.File(cached.getPath() + ".tmp");
                try (java.io.FileOutputStream fo = new java.io.FileOutputStream(tmp)) { fo.write(raw); }
                //noinspection ResultOfMethodCallIgnored
                tmp.renameTo(cached);
            } catch (Exception e) {
                Log.d(TAG, "page cache write failed: " + e);
            }
        }
        return htmlResponse(rewriteHtml(new String(raw, StandardCharsets.UTF_8)), c.getHeaderField("Content-Security-Policy"));
    }

    /** Viewport content that lays the page out at LAYOUT_WIDTH and scales it to the screen. */
    static String viewport(float scale) {
        String s = String.format(Locale.US, "%.4f", scale);
        return "width=" + LAYOUT_WIDTH + ", initial-scale=" + s + ", minimum-scale=" + s + ", maximum-scale=" + s + ", user-scalable=no";
    }

    /** Pin the layout to 1280 CSS px scaled to the screen, and load the TV layer before the site's code. */
    String rewriteHtml(String html) {
        String inject = "<meta name=\"viewport\" content=\"" + viewport(config.pageScale()) + "\">" +
                "<link rel=\"stylesheet\" href=\"/__tvapp__/tv.css\">" +
                "<script src=\"/__tvapp__/tv.js\"></script>" +
                // Open connections early to the hosts every screen needs (images, catalogue API, players).
                SiteConfig.INJECTION_HEAD;
        html = VIEWPORT_META.matcher(html).replaceAll("");
        Matcher m = HEAD_OPEN.matcher(html);
        if (m.find()) return html.substring(0, m.end()) + inject + html.substring(m.end());
        return inject + html;
    }

    private WebResourceResponse fetchPassThrough(String url, WebResourceRequest req) throws Exception {
        HttpURLConnection c = open(url, req);
        int code = c.getResponseCode();
        if (code < 200 || code >= 300) { c.disconnect(); return null; }
        String ct = c.getContentType();
        String mime = ct == null ? "application/octet-stream" : ct.split(";")[0].trim();
        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", "*");
        headers.put("Cache-Control", "public, max-age=604800");
        return new WebResourceResponse(mime, null, code, "OK", headers, c.getInputStream());
    }

    private HttpURLConnection open(String url, WebResourceRequest req) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setUseCaches(true); // HttpResponseCache installed in MainActivity
        for (Map.Entry<String, String> h : req.getRequestHeaders().entrySet()) {
            String k = h.getKey();
            if (k.equalsIgnoreCase("Accept-Encoding") || k.equalsIgnoreCase("Cookie")) continue;
            c.setRequestProperty(k, h.getValue());
        }
        c.setRequestProperty("User-Agent", config.userAgent());
        return c;
    }

    private static void storeCookies(String url, HttpURLConnection c) {
        Map<String, List<String>> hf = c.getHeaderFields();
        if (hf == null) return;
        CookieManager cm = CookieManager.getInstance();
        for (Map.Entry<String, List<String>> e : hf.entrySet()) {
            if (e.getKey() != null && e.getKey().equalsIgnoreCase("Set-Cookie")) {
                for (String v : e.getValue()) cm.setCookie(url, v);
            }
        }
    }

    private WebResourceResponse asset(String name, boolean site) {
        try {
            if (name.equals("tv.js")) {
                if (tvJs == null) tvJs = readAll(assets.open("tv/tv.js"));
                // Player frames never get the bridge token.
                String cfg = site ? config.tvConfigJson() : "{\"frame\":true,\"site\":" + SiteConfig.TV_SITE_JSON + "}";
                byte[] prefix = ("window.__TV_CFG=" + cfg + ";\n").getBytes(StandardCharsets.UTF_8);
                byte[] all = new byte[prefix.length + tvJs.length];
                System.arraycopy(prefix, 0, all, 0, prefix.length);
                System.arraycopy(tvJs, 0, all, prefix.length, tvJs.length);
                return text("application/javascript", all);
            }
            if (name.equals("tv.css")) {
                if (tvCss == null) tvCss = readAll(assets.open("tv/tv.css"));
                return text("text/css", tvCss);
            }
        } catch (Exception e) {
            Log.w(TAG, "asset " + name, e);
        }
        return empty(404);
    }

    /** tv.js source with config, for the fallback injection path (evaluateJavascript). */
    String tvJsSource() {
        try {
            if (tvJs == null) tvJs = readAll(assets.open("tv/tv.js"));
            return "window.__TV_CFG=" + config.tvConfigJson() + ";\n" + new String(tvJs, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }

    String tvCssSource() {
        try {
            if (tvCss == null) tvCss = readAll(assets.open("tv/tv.css"));
            return new String(tvCss, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }

    private static WebResourceResponse text(String mime, byte[] body) {
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        return new WebResourceResponse(mime, "utf-8", 200, "OK", h, new ByteArrayInputStream(body));
    }

    static WebResourceResponse empty(int code) {
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", "*");
        return new WebResourceResponse("text/plain", "utf-8", code, code == 200 ? "OK" : "Not Found", h,
                new ByteArrayInputStream(new byte[0]));
    }

    static byte[] readAll(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream(64 * 1024);
        byte[] buf = new byte[32 * 1024];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        return bo.toByteArray();
    }
}
