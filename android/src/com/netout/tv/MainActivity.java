package com.netout.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.http.HttpResponseCache;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;

import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * NetOut for Android TV.
 *
 * One full-screen WebView showing the configured site, plus native layers:
 *  - remote keys → TV layer (tv.js) focus navigation, or → the video player when one is open
 *  - pointer mode (hold OK) → on-screen pointer that taps / hovers / scrolls anything
 *  - side menu (hold BACK or press MENU) → phone-remote QR code, pointer, trailers, ad blocker, reload, exit
 *  - phone remote server → search on the phone and play on the TV
 */
public class MainActivity extends Activity implements PageInterceptor.ConfigSource, RemoteServer.Handler, CursorView.Listener {
    private static final String TAG = "NetOutTV";
    private static final long LONG_PRESS_MS = 650;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final String token = UUID.randomUUID().toString();

    private FrameLayout root;
    private WebView web;
    private CursorView cursor;
    private View splash, errorView, hintView;
    private LinearLayout menu;
    private TextView menuUrl, menuPointer, menuTrailers, menuAdblock;
    private ImageView menuQr;
    private View customView;
    private WebChromeClient.CustomViewCallback customCallback;

    private SharedPreferences prefs;
    private AdBlocker adBlocker;
    private PageInterceptor interceptor;
    private RemoteServer server;
    private String userAgent;
    private float pageScale = 1f;

    // page state reported by tv.js
    private volatile String pageStateJson = "{}";
    private boolean pageReady, playerMode, playerHelper, inputFocused, onHome = true;
    private boolean cursorMode;
    private final List<String> pendingJs = new ArrayList<>();
    private int popupsBlocked;

    // keys
    private boolean okDown, okLongFired, backDown, backLongFired;
    private long lastBackAt, lastPlayerRepeat, lastToastAt;
    private final Runnable okLong = () -> { okLongFired = true; setCursorMode(!cursorMode); };
    private final Runnable backLong = () -> { backLongFired = true; showMenu(); };

    private ConnectivityManager.NetworkCallback netCallback;
    private volatile String playerInfoJson = "null";
    private boolean keyboardOpen;
    private final java.util.concurrent.ConcurrentHashMap<String, java.util.concurrent.ArrayBlockingQueue<String>> playerWaiters = new java.util.concurrent.ConcurrentHashMap<>();
    private final java.util.concurrent.atomic.AtomicInteger playerSeq = new java.util.concurrent.atomic.AtomicInteger();
    private android.net.nsd.NsdManager nsd;
    private android.net.nsd.NsdManager.RegistrationListener nsdListener;

    // ------------------------------------------------------------------
    // Lifecycle
    // ------------------------------------------------------------------

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (!SiteConfig.isSelected()) { // several sites in this APK: ask which one first
            startActivity(new android.content.Intent(this, PickerActivity.class));
            finish();
            return;
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
        prefs = getSharedPreferences("netout", MODE_PRIVATE);

        try {
            HttpResponseCache.install(new File(getCacheDir(), "http"), 120L * 1024 * 1024);
        } catch (Exception e) {
            Log.w(TAG, "no http cache", e);
        }

        DisplayMetrics dm = new DisplayMetrics();
        getWindowManager().getDefaultDisplay().getRealMetrics(dm);
        int widthPx = Math.max(dm.widthPixels, dm.heightPixels); // TVs are landscape
        pageScale = (widthPx / dm.density) / PageInterceptor.LAYOUT_WIDTH;

        adBlocker = new AdBlocker(getAssets());
        adBlocker.setEnabled(prefs.getBoolean("adblock", true));
        interceptor = new PageInterceptor(getAssets(), adBlocker, this, getCacheDir());

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        setContentView(root);

        createWebView();
        cursor = new CursorView(this);
        cursor.setListener(this);
        cursor.setVisibility(View.GONE);
        root.addView(cursor, match());
        splash = buildSplash();
        root.addView(splash, match());
        buildMenu();

        server = new RemoteServer(getAssets(), this);
        server.start();
        ui.postDelayed(this::registerNsd, 1500); // let the phone app find this TV automatically
        watchNetwork();

        web.loadUrl(SiteConfig.HOME);
        checkWebViewVersion();
        ui.postDelayed(this::maybeShowHint, 6000);
        ui.postDelayed(() -> splash.setVisibility(View.GONE), 15000); // never stay stuck on the splash
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) { web.onResume(); web.resumeTimers(); }
    }

    @Override protected void onPause() {
        if (web != null) {
            web.evaluateJavascript("document.querySelectorAll('video').forEach(function(v){try{v.pause()}catch(e){}})", null);
            if (playerMode) js("__tv.playerKey('pause')", null);
            web.onPause();
        }
        super.onPause();
    }

    @Override protected void onStop() {
        if (web != null) web.pauseTimers();
        HttpResponseCache c = HttpResponseCache.getInstalled();
        if (c != null) c.flush();
        super.onStop();
    }

    @Override protected void onDestroy() {
        unregisterNsd();
        if (server != null) server.stop();
        if (netCallback != null) {
            try { ((ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE)).unregisterNetworkCallback(netCallback); } catch (Exception ignored) { }
        }
        if (web != null) { root.removeView(web); web.destroy(); web = null; }
        super.onDestroy();
    }

    private static FrameLayout.LayoutParams match() {
        return new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
    }

    private int dp(float v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    // ------------------------------------------------------------------
    // WebView
    // ------------------------------------------------------------------

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void createWebView() {
        WebView w = new WebView(this);
        w.setBackgroundColor(Color.BLACK);
        w.setFocusable(true);
        w.setFocusableInTouchMode(true);
        w.setOverScrollMode(View.OVER_SCROLL_NEVER);
        w.setVerticalScrollBarEnabled(false);
        w.setHorizontalScrollBarEnabled(false);

        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setSupportMultipleWindows(true);            // + onCreateWindow=false → popups are dropped
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setOffscreenPreRaster(true);                // smoother scrolling of long rows
        userAgent = desktopUserAgent(WebSettings.getDefaultUserAgent(this));
        s.setUserAgentString(userAgent);

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(w, true);
        if (Build.VERSION.SDK_INT >= 26) w.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true);

        w.addJavascriptInterface(new Bridge(), "TVNative");
        w.setWebViewClient(new Client());
        w.setWebChromeClient(new Chrome());
        root.addView(w, 0, match());
        web = w;
        w.requestFocus();
    }

    /** Desktop Chrome UA (same engine version): the site and players serve their full TV-friendly layout. */
    static String desktopUserAgent(String def) {
        Matcher m = Pattern.compile("Chrome/([\\d.]+)").matcher(def == null ? "" : def);
        String v = m.find() ? m.group(1) : "120.0.0.0";
        return "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + v + " Safari/537.36";
    }

    private void js(String code, android.webkit.ValueCallback<String> cb) {
        if (web == null) return;
        web.evaluateJavascript("(function(){try{if(!window.__tv)return 'nojs';return String(" + code + ");}catch(e){return 'err:'+e;}})()", cb);
    }

    /** Run a TV-layer call now, or as soon as the page's TV layer is ready. */
    private void jsWhenReady(String code) {
        if (pageReady) js(code, null);
        else synchronized (pendingJs) { pendingJs.add(code); }
    }

    private void flushPending() {
        List<String> copy;
        synchronized (pendingJs) { copy = new ArrayList<>(pendingJs); pendingJs.clear(); }
        for (String c : copy) js(c, null);
    }

    private final class Client extends WebViewClient {
        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            return interceptor.intercept(request);
        }

        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return blockNavigation(request.getUrl().toString(), request.isForMainFrame());
        }

        @SuppressWarnings("deprecation")
        @Override public boolean shouldOverrideUrlLoading(WebView view, String url) {
            return blockNavigation(url, true);
        }

        @Override public void onPageStarted(WebView view, String url, Bitmap favicon) {
            pageReady = false;
            errorView(false);
        }

        @Override public void onPageFinished(WebView view, String url) {
            // Fallback if the page was served without our injected TV layer.
            view.evaluateJavascript("typeof window.__tv", v -> {
                if (v != null && v.contains("undefined") && url != null && url.contains(SiteConfig.HOST)) {
                    String css = JSONObject.quote(interceptor.tvCssSource());
                    view.evaluateJavascript("(function(){var s=document.createElement('style');s.textContent=" + css + ";document.head.appendChild(s);})();", null);
                    view.evaluateJavascript(interceptor.tvJsSource(), null);
                }
            });
            ui.postDelayed(() -> splash.setVisibility(View.GONE), 700);
        }

        @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) {
                Log.w(TAG, "main frame error " + error.getErrorCode() + " " + error.getDescription());
                splash.setVisibility(View.GONE);
                errorView(true);
            }
        }

        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // Low-memory TV boxes can kill the renderer: rebuild the WebView instead of crashing.
            Log.e(TAG, "renderer gone, crashed=" + detail.didCrash());
            String url = view.getUrl();
            root.removeView(view);
            view.destroy();
            web = null;
            createWebView();
            web.loadUrl(url != null && url.contains(SiteConfig.HOST) ? url : SiteConfig.HOME);
            return true;
        }
    }

    /** Main-frame navigation may only stay on the site; ad redirects / app-store intents are blocked. */
    private boolean blockNavigation(String url, boolean mainFrame) {
        android.net.Uri u = android.net.Uri.parse(url);
        String scheme = u.getScheme() == null ? "" : u.getScheme();
        if (!scheme.equals("http") && !scheme.equals("https")) {
            return !scheme.equals("about") && !scheme.equals("data") && !scheme.equals("blob");
        }
        if (!mainFrame) return false;
        String host = u.getHost() == null ? "" : u.getHost();
        if (host.equals(SiteConfig.HOST)) return false;
        popupsBlocked++;
        toastOnce("Blocked redirect to " + host);
        return true;
    }

    private final class Chrome extends WebChromeClient {
        @Override public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, android.os.Message resultMsg) {
            popupsBlocked++; // pop-ups / pop-unders never open
            return false;
        }

        @Override public void onShowCustomView(View view, CustomViewCallback callback) {
            if (customView != null) { callback.onCustomViewHidden(); return; }
            customView = view;
            customCallback = callback;
            view.setBackgroundColor(Color.BLACK);
            root.addView(view, 1, match());
        }

        @Override public void onHideCustomView() {
            if (customView == null) return;
            root.removeView(customView);
            customView = null;
            if (customCallback != null) customCallback.onCustomViewHidden();
            customCallback = null;
            web.requestFocus();
        }

        @Override public Bitmap getDefaultVideoPoster() {
            return Bitmap.createBitmap(2, 2, Bitmap.Config.ARGB_8888); // no grey "play" poster flash
        }

        @Override public void onPermissionRequest(PermissionRequest request) { request.deny(); }

        @Override public boolean onConsoleMessage(ConsoleMessage m) {
            if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Log.d(TAG, "console: " + m.message());
            return true;
        }
    }

    private void exitFullscreen() {
        if (customView != null) {
            WebChromeClient c = web.getWebChromeClient();
            if (c != null) c.onHideCustomView();
        }
    }

    // ------------------------------------------------------------------
    // JS bridge (called by tv.js on the page; the token keeps player iframes / ads out)
    // ------------------------------------------------------------------

    private final class Bridge {
        @JavascriptInterface public void state(String t, String json) {
            if (!token.equals(t)) return;
            ui.post(() -> applyState(json));
        }

        @JavascriptInterface public void ready(String t, String url) {
            if (!token.equals(t)) return;
            ui.post(() -> {
                pageReady = true;
                splash.setVisibility(View.GONE);
                flushPending();
                if (cursorMode) js("__tv.setCursor(true)", null);
            });
        }

        @JavascriptInterface public void showKeyboard(String t, String x) {
            if (!token.equals(t)) return;
            ui.postDelayed(() -> {
                web.requestFocus();
                InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null) imm.showSoftInput(web, InputMethodManager.SHOW_IMPLICIT);
            }, 120);
        }

        /** Live playback info from the player frame (position, paused, skip/next buttons). */
        @JavascriptInterface public void player(String t, String json) {
            if (!token.equals(t)) return;
            playerInfoJson = json == null || json.isEmpty() ? "null" : json;
        }

        /** Answer to a phone player command (options lists, select results). */
        @JavascriptInterface public void playerReply(String t, String json) {
            if (!token.equals(t)) return;
            try {
                String id = new JSONObject(json).optString("id");
                java.util.concurrent.ArrayBlockingQueue<String> q = playerWaiters.get(id);
                if (q != null) q.offer(json);
            } catch (Exception ignored) { }
        }

        /** "TV keyboard / voice" key: a real tap on the search box so the system keyboard opens. */
        @JavascriptInterface public void imeTap(String t, String json) {
            if (!token.equals(t)) return;
            ui.post(() -> {
                try {
                    JSONObject o = new JSONObject(json);
                    float scale = web.getWidth() / (float) Math.max(1, o.optDouble("vw", 1280));
                    tap((float) o.optDouble("x") * scale, (float) o.optDouble("y") * scale);
                    ui.postDelayed(() -> {
                        web.requestFocus();
                        InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
                        if (imm != null) imm.showSoftInput(web, InputMethodManager.SHOW_FORCED);
                    }, 250);
                } catch (Exception ignored) { }
            });
        }

        @JavascriptInterface public void blocked(String t, String url) {
            if (!token.equals(t)) return;
            ui.post(() -> popupsBlocked++);
        }

        @JavascriptInterface public void toast(String t, String msg) {
            if (!token.equals(t)) return;
            ui.post(() -> toastOnce(msg));
        }
    }

    private void applyState(String json) {
        pageStateJson = json;
        try {
            JSONObject o = new JSONObject(json);
            boolean wasPlayer = playerMode;
            playerMode = o.optBoolean("player");
            playerHelper = o.optBoolean("playerHelper");
            inputFocused = o.optBoolean("input");
            onHome = o.optBoolean("home");
            keyboardOpen = o.optBoolean("keyboard");
            if (!o.optBoolean("player")) playerInfoJson = "null";
            if (playerMode != wasPlayer) {
                // Keep the screen awake while a video is open (no screensaver mid-movie).
                if (playerMode) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                // While a video plays, give its memory to the video: no pre-rendering of off-screen page tiles.
                if (web != null) web.getSettings().setOffscreenPreRaster(!playerMode);
            }
        } catch (Exception ignored) { }
    }

    // ------------------------------------------------------------------
    // Remote keys
    // ------------------------------------------------------------------

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int code = e.getKeyCode();
        int action = e.getAction();

        // Keys typed on the on-screen keyboard go straight to the page.
        if ((e.getFlags() & KeyEvent.FLAG_SOFT_KEYBOARD) != 0) return super.dispatchKeyEvent(e);

        if (menu.getVisibility() == View.VISIBLE) {
            if (code == KeyEvent.KEYCODE_BACK || code == KeyEvent.KEYCODE_MENU || code == KeyEvent.KEYCODE_ESCAPE) {
                if (action == KeyEvent.ACTION_UP) hideMenu();
                return true;
            }
            return super.dispatchKeyEvent(e); // native focus moves through the menu buttons
        }
        if (errorView != null && errorView.getVisibility() == View.VISIBLE && code != KeyEvent.KEYCODE_BACK) {
            return super.dispatchKeyEvent(e);
        }
        // Hardware keyboard typing into a focused text box.
        if (inputFocused && isTypingKey(code)) return super.dispatchKeyEvent(e);

        switch (code) {
            case KeyEvent.KEYCODE_MENU:
            case KeyEvent.KEYCODE_SETTINGS:
            case KeyEvent.KEYCODE_INFO:
                if (action == KeyEvent.ACTION_UP) showMenu();
                return true;

            case KeyEvent.KEYCODE_BACK:
            case KeyEvent.KEYCODE_ESCAPE:
            case KeyEvent.KEYCODE_BUTTON_B:
                if (action == KeyEvent.ACTION_DOWN && e.getRepeatCount() == 0) {
                    backDown = true; backLongFired = false;
                    ui.postDelayed(backLong, 800);
                } else if (action == KeyEvent.ACTION_UP && backDown) {
                    backDown = false;
                    ui.removeCallbacks(backLong);
                    if (!backLongFired) onBack();
                }
                return true;

            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER:
            case KeyEvent.KEYCODE_BUTTON_A:
                if (action == KeyEvent.ACTION_DOWN && e.getRepeatCount() == 0) {
                    okDown = true; okLongFired = false;
                    ui.postDelayed(okLong, LONG_PRESS_MS);
                } else if (action == KeyEvent.ACTION_UP && okDown) {
                    okDown = false;
                    ui.removeCallbacks(okLong);
                    if (!okLongFired) onOk();
                }
                return true;

            case KeyEvent.KEYCODE_DPAD_UP:
            case KeyEvent.KEYCODE_DPAD_DOWN:
            case KeyEvent.KEYCODE_DPAD_LEFT:
            case KeyEvent.KEYCODE_DPAD_RIGHT: {
                String dir = code == KeyEvent.KEYCODE_DPAD_UP ? "up" : code == KeyEvent.KEYCODE_DPAD_DOWN ? "down"
                        : code == KeyEvent.KEYCODE_DPAD_LEFT ? "left" : "right";
                if (action == KeyEvent.ACTION_DOWN) onDirection(dir, e.getRepeatCount() > 0);
                else if (action == KeyEvent.ACTION_UP && cursorMode) cursor.release(dir);
                return true;
            }

            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_HEADSETHOOK:
                if (action == KeyEvent.ACTION_DOWN && e.getRepeatCount() == 0) playerCommand("playpause");
                return true;
            case KeyEvent.KEYCODE_MEDIA_PLAY:
                if (action == KeyEvent.ACTION_DOWN && e.getRepeatCount() == 0) playerCommand("play");
                return true;
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_STOP:
                if (action == KeyEvent.ACTION_DOWN && e.getRepeatCount() == 0) playerCommand("pause");
                return true;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
            case KeyEvent.KEYCODE_MEDIA_SKIP_FORWARD:
                if (action == KeyEvent.ACTION_DOWN) playerCommand("ff");
                return true;
            case KeyEvent.KEYCODE_MEDIA_REWIND:
            case KeyEvent.KEYCODE_MEDIA_SKIP_BACKWARD:
                if (action == KeyEvent.ACTION_DOWN) playerCommand("rew");
                return true;
            case KeyEvent.KEYCODE_PAGE_DOWN:
            case KeyEvent.KEYCODE_CHANNEL_DOWN:
                if (action == KeyEvent.ACTION_DOWN && !playerMode) for (int i = 0; i < 3; i++) onDirection("down", true);
                return true;
            case KeyEvent.KEYCODE_PAGE_UP:
            case KeyEvent.KEYCODE_CHANNEL_UP:
                if (action == KeyEvent.ACTION_DOWN && !playerMode) for (int i = 0; i < 3; i++) onDirection("up", true);
                return true;
            default:
                return super.dispatchKeyEvent(e);
        }
    }

    private static boolean isTypingKey(int code) {
        return (code >= KeyEvent.KEYCODE_0 && code <= KeyEvent.KEYCODE_9) || (code >= KeyEvent.KEYCODE_A && code <= KeyEvent.KEYCODE_Z)
                || code == KeyEvent.KEYCODE_SPACE || code == KeyEvent.KEYCODE_DEL || code == KeyEvent.KEYCODE_FORWARD_DEL
                || code == KeyEvent.KEYCODE_PERIOD || code == KeyEvent.KEYCODE_COMMA || code == KeyEvent.KEYCODE_MINUS;
    }

    void onDirection(String dir, boolean repeat) {
        if (cursorMode) { cursor.press(dir); return; }
        if (playerMode || customView != null) {
            long now = SystemClock.uptimeMillis();
            if (repeat && now - lastPlayerRepeat < 180) return; // holding ◀/▶ scrubs at a sane rate
            lastPlayerRepeat = now;
            playerCommand(dir);
            return;
        }
        js("__tv.key('" + dir + "'," + repeat + ")", null);
    }

    void onOk() {
        if (cursorMode) { tapAtPointer(); return; }
        if (playerMode || customView != null) { playerCommand("ok"); return; }
        js("__tv.ok()", null);
    }

    void onBack() {
        if (cursorMode) { setCursorMode(false); return; }
        if (customView != null) { exitFullscreen(); return; }
        js("__tv.back()", r -> {
            if (r != null && r.contains("handled") && !r.contains("unhandled")) return;
            if (r != null && r.contains("nojs") && web.canGoBack()) { web.goBack(); return; }
            if (!onHome && web != null && web.canGoBack()) web.goBack();
            else if (!onHome) js("__tv.home()", null);
            else confirmExit();
        });
    }

    private void confirmExit() {
        long now = SystemClock.uptimeMillis();
        if (now - lastBackAt < 2500) { finish(); return; }
        lastBackAt = now;
        Toast.makeText(this, "Press Back again to exit", Toast.LENGTH_SHORT).show();
    }

    /** Keys for the video player: sent to the TV layer inside the player frame, or as raw keys as a fallback. */
    void playerCommand(String k) {
        if (!playerMode && customView == null) {
            if (k.equals("up") || k.equals("down") || k.equals("left") || k.equals("right")) js("__tv.key('" + k + "',false)", null);
            else if (k.equals("ok")) js("__tv.ok()", null);
            return;
        }
        js("__tv.playerKey('" + k + "')", r -> {
            if ("\"ok\"".equals(r)) return;
            // Player without our layer: use the keyboard shortcuts every web player understands.
            js("__tv.focusPlayer()", null);
            int code;
            switch (k) {
                case "ok": case "playpause": case "play": case "pause": code = KeyEvent.KEYCODE_SPACE; break;
                case "left": case "rew": code = KeyEvent.KEYCODE_DPAD_LEFT; break;
                case "right": case "ff": code = KeyEvent.KEYCODE_DPAD_RIGHT; break;
                case "up": code = KeyEvent.KEYCODE_DPAD_UP; break;
                case "down": code = KeyEvent.KEYCODE_DPAD_DOWN; break;
                default: return;
            }
            View target = customView != null ? customView : web;
            long t = SystemClock.uptimeMillis();
            target.dispatchKeyEvent(new KeyEvent(t, t, KeyEvent.ACTION_DOWN, code, 0));
            target.dispatchKeyEvent(new KeyEvent(t, t + 30, KeyEvent.ACTION_UP, code, 0));
        });
    }

    // ------------------------------------------------------------------
    // Pointer mode
    // ------------------------------------------------------------------

    void setCursorMode(boolean on) {
        if (cursorMode == on) return;
        cursorMode = on;
        cursor.releaseAll();
        cursor.setVisibility(on ? View.VISIBLE : View.GONE);
        if (on) {
            cursor.center();
            if (!prefs.getBoolean("pointerHintShown", false)) {
                prefs.edit().putBoolean("pointerHintShown", true).apply();
                Toast.makeText(this, "Pointer mode: move with the arrows, OK to click. Hold OK or press Back to exit.", Toast.LENGTH_LONG).show();
            }
        }
        js("__tv.setCursor(" + on + ")", null);
        updateMenuLabels();
    }

    private void tapAtPointer() {
        float x = cursor.pointerX(), y = cursor.pointerY();
        cursor.pulse();
        tap(x, y);
    }

    private void tap(float x, float y) {
        View target = customView != null ? customView : web;
        if (target == null) return;
        final long t0 = SystemClock.uptimeMillis();
        MotionEvent down = MotionEvent.obtain(t0, t0, MotionEvent.ACTION_DOWN, x, y, 0);
        down.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        target.dispatchTouchEvent(down);
        down.recycle();
        ui.postDelayed(() -> {
            MotionEvent up = MotionEvent.obtain(t0, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x, y, 0);
            up.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            target.dispatchTouchEvent(up);
            up.recycle();
        }, 50);
    }

    private MotionEvent mouseEvent(int action, float x, float y, float vscroll, float hscroll) {
        MotionEvent.PointerProperties[] pp = { new MotionEvent.PointerProperties() };
        pp[0].id = 0;
        pp[0].toolType = MotionEvent.TOOL_TYPE_MOUSE;
        MotionEvent.PointerCoords[] pc = { new MotionEvent.PointerCoords() };
        pc[0].x = x;
        pc[0].y = y;
        pc[0].setAxisValue(MotionEvent.AXIS_VSCROLL, vscroll);
        pc[0].setAxisValue(MotionEvent.AXIS_HSCROLL, hscroll);
        long t = SystemClock.uptimeMillis();
        return MotionEvent.obtain(t, t, action, 1, pp, pc, 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_MOUSE, 0);
    }

    @Override public void onPointerMoved(float x, float y) {
        View target = customView != null ? customView : web;
        if (target == null) return;
        MotionEvent ev = mouseEvent(MotionEvent.ACTION_HOVER_MOVE, x, y, 0, 0);
        target.dispatchGenericMotionEvent(ev); // hover effects / player controls appear like with a mouse
        ev.recycle();
    }

    @Override public void onEdgeScroll(float x, float y, int dx, int dy) {
        scrollAt(x, y, -dy, -dx);
    }

    private void scrollAt(float x, float y, float v, float h) {
        View target = customView != null ? customView : web;
        if (target == null) return;
        MotionEvent ev = mouseEvent(MotionEvent.ACTION_SCROLL, x, y, v, h);
        target.dispatchGenericMotionEvent(ev); // scrolls whatever is under the pointer (rows, modals, iframes)
        ev.recycle();
    }

    // ------------------------------------------------------------------
    // Phone remote (called on server threads)
    // ------------------------------------------------------------------

    @Override public String stateJson() {
        try {
            JSONObject o = new JSONObject();
            o.put("tv", new JSONObject(pageStateJson));
            o.put("pointer", cursorMode);
            o.put("adblock", adBlocker.isEnabled());
            o.put("blocked", adBlocker.blockedCount());
            o.put("popupsBlocked", popupsBlocked);
            o.put("trailers", prefs.getBoolean("trailers", false));
            o.put("ready", pageReady);
            o.put("player", playerMode ? new org.json.JSONTokener(playerInfoJson).nextValue() : JSONObject.NULL);
            o.put("keyboard", keyboardOpen);
            android.media.AudioManager am = (android.media.AudioManager) getSystemService(AUDIO_SERVICE);
            if (am != null) {
                o.put("volume", am.getStreamVolume(android.media.AudioManager.STREAM_MUSIC));
                o.put("volumeMax", am.getStreamMaxVolume(android.media.AudioManager.STREAM_MUSIC));
            }
            o.put("version", BuildConfigInfo.VERSION);
            o.put("device", Build.MANUFACTURER + " " + Build.MODEL);
            o.put("app", "netout-tv");
            return o.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    @Override public String command(JSONObject c) {
        final String cmd = c.optString("cmd");
        ui.post(() -> runCommand(cmd, c));
        return "{\"ok\":true}";
    }

    private void runCommand(String cmd, JSONObject c) {
        if (web == null) return;
        if (menu.getVisibility() == View.VISIBLE && !cmd.equals("key")) hideMenu();
        switch (cmd) {
            case "key": {
                String k = c.optString("key");
                if (menu.getVisibility() == View.VISIBLE) {
                    if (k.equals("back") || k.equals("menu")) { hideMenu(); return; }
                    int code = k.equals("up") ? KeyEvent.KEYCODE_DPAD_UP : k.equals("down") ? KeyEvent.KEYCODE_DPAD_DOWN
                            : k.equals("ok") ? KeyEvent.KEYCODE_DPAD_CENTER : 0;
                    if (code != 0) {
                        long t = SystemClock.uptimeMillis();
                        menu.dispatchKeyEvent(new KeyEvent(t, t, KeyEvent.ACTION_DOWN, code, 0));
                        menu.dispatchKeyEvent(new KeyEvent(t, t, KeyEvent.ACTION_UP, code, 0));
                    }
                    return;
                }
                switch (k) {
                    case "up": case "down": case "left": case "right":
                        if (cursorMode) { float s = dp(40); cursor.moveBy(k.equals("left") ? -s : k.equals("right") ? s : 0, k.equals("up") ? -s : k.equals("down") ? s : 0); }
                        else onDirection(k, false);
                        break;
                    case "ok": onOk(); break;
                    case "back": onBack(); break;
                    case "home": setCursorMode(false); exitFullscreen(); js("__tv.home()", null); break;
                    case "menu": showMenu(); break;
                    case "playpause": case "play": case "pause": case "ff": case "rew": playerCommand(k); break;
                    case "pointer": setCursorMode(!cursorMode); break;
                    case "volup": adjustVolume(android.media.AudioManager.ADJUST_RAISE); break;
                    case "voldown": adjustVolume(android.media.AudioManager.ADJUST_LOWER); break;
                    case "volmute": adjustVolume(android.media.AudioManager.ADJUST_TOGGLE_MUTE); break;
                }
                break;
            }
            case "open": {
                setCursorMode(false);
                exitFullscreen();
                JSONObject o = new JSONObject();
                try {
                    o.put("type", c.optString("type", "movie"));
                    o.put("id", c.optInt("id"));
                    o.put("play", c.optBoolean("play"));
                    if (c.has("season")) o.put("season", c.optInt("season"));
                    if (c.has("episode")) o.put("episode", c.optInt("episode"));
                } catch (Exception ignored) { }
                ensureOnSite();
                jsWhenReady("__tv.open(" + o + ")");
                break;
            }
            case "search":
                setCursorMode(false);
                exitFullscreen();
                ensureOnSite();
                jsWhenReady("__tv.search(" + RemoteServer.quote(c.optString("q")) + ")");
                break;
            case "text":
                jsWhenReady("__tv.text(" + RemoteServer.quote(c.optString("text")) + "," + c.optBoolean("submit") + ")");
                break;
            case "pointer":
                if (!cursorMode) setCursorMode(true);
                cursor.moveBy((float) c.optDouble("dx", 0) * dp(1), (float) c.optDouble("dy", 0) * dp(1));
                break;
            case "click":
                if (!cursorMode) setCursorMode(true);
                tapAtPointer();
                break;
            case "scroll":
                scrollAt(cursorMode ? cursor.pointerX() : root.getWidth() / 2f, cursorMode ? cursor.pointerY() : root.getHeight() / 2f,
                        (float) -c.optDouble("dy", 0), 0);
                break;
            case "setting":
                applySetting(c.optString("name"), c.optBoolean("value"));
                break;
            case "reload":
                reloadFresh();
                break;
        }
    }

    /** Phone → player command, answered synchronously (called on a server thread, waits ≤ 8 s). */
    @Override public String player(JSONObject req) {
        final String id = "p" + playerSeq.incrementAndGet();
        java.util.concurrent.ArrayBlockingQueue<String> q = new java.util.concurrent.ArrayBlockingQueue<>(1);
        playerWaiters.put(id, q);
        try {
            req.put("id", id);
            final String js = "__tv.playerCmd(" + req + ")";
            ui.post(() -> js(js, r -> {
                if (r != null && r.contains("nojs")) q.offer("{\"id\":\"" + id + "\",\"ok\":false,\"error\":\"TV page not ready\"}");
            }));
            String res = q.poll(8, java.util.concurrent.TimeUnit.SECONDS);
            return res != null ? res : "{\"ok\":false,\"error\":\"The player did not answer\"}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + e.getClass().getSimpleName() + "\"}";
        } finally {
            playerWaiters.remove(id);
        }
    }

    private void adjustVolume(int direction) {
        android.media.AudioManager am = (android.media.AudioManager) getSystemService(AUDIO_SERVICE);
        if (am != null) am.adjustStreamVolume(android.media.AudioManager.STREAM_MUSIC, direction, android.media.AudioManager.FLAG_SHOW_UI);
    }

    /** Reload from the network (bypasses the instant-start page copy). */
    private void reloadFresh() {
        pageReady = false;
        String url = web.getUrl();
        if (url == null || !url.contains(SiteConfig.HOST)) url = SiteConfig.HOME;
        Map<String, String> h = new java.util.HashMap<>();
        h.put("Cache-Control", "no-cache");
        web.loadUrl(url, h);
    }

    /** Announce the phone-remote server on the LAN (mDNS / DNS-SD) as _netouttv._tcp. */
    private void registerNsd() {
        int port = server == null ? -1 : server.port();
        if (port < 0) { ui.postDelayed(this::registerNsd, 1000); return; }
        try {
            android.net.nsd.NsdServiceInfo info = new android.net.nsd.NsdServiceInfo();
            info.setServiceName(SiteConfig.NAME + " TV (" + Build.MODEL + ")");
            info.setServiceType("_netouttv._tcp");
            info.setPort(port);
            nsd = (android.net.nsd.NsdManager) getSystemService(Context.NSD_SERVICE);
            nsdListener = new android.net.nsd.NsdManager.RegistrationListener() {
                @Override public void onServiceRegistered(android.net.nsd.NsdServiceInfo i) { Log.i(TAG, "NSD registered " + i.getServiceName()); }
                @Override public void onRegistrationFailed(android.net.nsd.NsdServiceInfo i, int err) { Log.w(TAG, "NSD failed " + err); }
                @Override public void onServiceUnregistered(android.net.nsd.NsdServiceInfo i) { }
                @Override public void onUnregistrationFailed(android.net.nsd.NsdServiceInfo i, int err) { }
            };
            nsd.registerService(info, android.net.nsd.NsdManager.PROTOCOL_DNS_SD, nsdListener);
        } catch (Exception e) {
            Log.w(TAG, "NSD", e);
        }
    }

    private void unregisterNsd() {
        try { if (nsd != null && nsdListener != null) nsd.unregisterService(nsdListener); } catch (Exception ignored) { }
    }

    /** If an error page or something else is showing, get back to the site first. */
    private void ensureOnSite() {
        String url = web.getUrl();
        if (url == null || !url.contains(SiteConfig.HOST) || (errorView != null && errorView.getVisibility() == View.VISIBLE)) {
            pageReady = false;
            web.loadUrl(SiteConfig.HOME);
        }
    }

    // ------------------------------------------------------------------
    // Settings
    // ------------------------------------------------------------------

    private void applySetting(String name, boolean value) {
        switch (name) {
            case "trailers":
                prefs.edit().putBoolean("trailers", value).apply();
                js("__tv.setConfig({trailers:" + value + "})", null);
                if (value) toastOnce("Trailers on — takes effect after reload");
                break;
            case "adblock":
                prefs.edit().putBoolean("adblock", value).apply();
                adBlocker.setEnabled(value);
                break;
            case "pointer":
                setCursorMode(value);
                break;
        }
        updateMenuLabels();
    }

    @Override public String tvConfigJson() {
        try {
            JSONObject o = new JSONObject();
            o.put("token", token);
            o.put("trailers", prefs.getBoolean("trailers", false));
            o.put("site", new JSONObject(SiteConfig.TV_SITE_JSON));
            o.put("viewport", PageInterceptor.viewport(pageScale));
            return o.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    @Override public float pageScale() { return pageScale; }
    @Override public String userAgent() { return userAgent; }

    // ------------------------------------------------------------------
    // Native UI: splash, error, hint, menu
    // ------------------------------------------------------------------

    private View buildSplash() {
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setGravity(Gravity.CENTER);
        l.setBackgroundColor(Color.BLACK);
        TextView logo = new TextView(this);
        logo.setText(SiteConfig.NAME.toUpperCase(java.util.Locale.ROOT));
        logo.setTextColor(0xFFE50914);
        logo.setTypeface(Typeface.create("sans-serif-condensed", Typeface.BOLD));
        logo.setTextSize(TypedValue.COMPLEX_UNIT_SP, 54);
        logo.setLetterSpacing(0.06f);
        l.addView(logo);
        ProgressBar pb = new ProgressBar(this);
        pb.setIndeterminate(true);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(36), dp(36));
        lp.topMargin = dp(24);
        l.addView(pb, lp);
        return l;
    }

    private void errorView(boolean show) {
        if (!show) { if (errorView != null) errorView.setVisibility(View.GONE); return; }
        if (errorView == null) {
            LinearLayout l = new LinearLayout(this);
            l.setOrientation(LinearLayout.VERTICAL);
            l.setGravity(Gravity.CENTER);
            l.setBackgroundColor(0xF0000000);
            TextView t = new TextView(this);
            t.setText("Can't reach " + SiteConfig.NAME);
            t.setTextColor(Color.WHITE);
            t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28);
            t.setTypeface(Typeface.DEFAULT_BOLD);
            l.addView(t);
            TextView d = new TextView(this);
            d.setText("Check the TV's internet connection. It will retry automatically.");
            d.setTextColor(0xFFBBBBBB);
            d.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
            d.setPadding(0, dp(10), 0, dp(26));
            l.addView(d);
            TextView retry = menuButton("Retry", v -> { errorView(false); web.reload(); });
            l.addView(retry, new LinearLayout.LayoutParams(dp(220), ViewGroup.LayoutParams.WRAP_CONTENT));
            errorView = l;
            root.addView(l, match());
        }
        errorView.setVisibility(View.VISIBLE);
        errorView.bringToFront();
        View retry = ((ViewGroup) errorView).getChildAt(2);
        retry.requestFocus();
    }

    private void watchNetwork() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            netCallback = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network network) {
                    ui.post(() -> {
                        if (errorView != null && errorView.getVisibility() == View.VISIBLE) { errorView(false); web.reload(); }
                        updateMenuLabels();
                    });
                }
            };
            cm.registerDefaultNetworkCallback(netCallback);
        } catch (Exception e) {
            Log.w(TAG, "network callback", e);
        }
    }

    private void maybeShowHint() {
        int shown = prefs.getInt("hintCount", 0);
        if (shown >= 3) return;
        prefs.edit().putInt("hintCount", shown + 1).apply();
        TextView t = new TextView(this);
        String url = phoneUrl();
        t.setText("Hold OK: pointer   •   Hold BACK: menu" + (url != null ? "   •   Phone remote: " + url : ""));
        t.setTextColor(Color.WHITE);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        t.setPadding(dp(18), dp(10), dp(18), dp(10));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xD9141414);
        bg.setCornerRadius(dp(24));
        bg.setStroke(dp(1), 0x40FFFFFF);
        t.setBackground(bg);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        lp.bottomMargin = dp(28);
        root.addView(t, lp);
        hintView = t;
        t.setAlpha(0f);
        t.animate().alpha(1f).setDuration(300).start();
        ui.postDelayed(() -> t.animate().alpha(0f).setDuration(400).withEndAction(() -> root.removeView(t)).start(), 9000);
    }

    String phoneUrl() {
        String ip = RemoteServer.lanAddress();
        int port = server == null ? -1 : server.port();
        if (ip == null || port < 0) return null;
        return "http://" + ip + (port == 80 ? "" : ":" + port);
    }

    private TextView menuButton(String text, View.OnClickListener l) {
        TextView b = new TextView(this);
        b.setText(text);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        b.setPadding(dp(18), dp(12), dp(18), dp(12));
        b.setFocusable(true);
        b.setClickable(true);
        b.setOnClickListener(l);
        GradientDrawable normal = new GradientDrawable();
        normal.setColor(0x1FFFFFFF);
        normal.setCornerRadius(dp(8));
        GradientDrawable focused = new GradientDrawable();
        focused.setColor(Color.WHITE);
        focused.setCornerRadius(dp(8));
        StateListDrawable sl = new StateListDrawable();
        sl.addState(new int[]{android.R.attr.state_focused}, focused);
        sl.addState(new int[]{}, normal);
        b.setBackground(sl);
        b.setTextColor(new android.content.res.ColorStateList(
                new int[][]{{android.R.attr.state_focused}, {}}, new int[]{Color.BLACK, Color.WHITE}));
        return b;
    }

    private void buildMenu() {
        menu = new LinearLayout(this);
        menu.setOrientation(LinearLayout.VERTICAL);
        menu.setPadding(dp(28), dp(28), dp(28), dp(20));
        GradientDrawable bg = new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, new int[]{0xF20A0A0A, 0xFA141414});
        menu.setBackground(bg);
        menu.setClickable(true);

        TextView title = new TextView(this);
        title.setText(SiteConfig.NAME.toUpperCase(java.util.Locale.ROOT));
        title.setTextColor(0xFFE50914);
        title.setTypeface(Typeface.create("sans-serif-condensed", Typeface.BOLD));
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30);
        menu.addView(title);

        TextView sub = new TextView(this);
        sub.setText("Phone remote — scan with your phone (same Wi-Fi)");
        sub.setTextColor(0xFFBBBBBB);
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        sub.setPadding(0, dp(14), 0, dp(10));
        menu.addView(sub);

        menuQr = new ImageView(this);
        menuQr.setBackgroundColor(Color.WHITE);
        menuQr.setPadding(dp(8), dp(8), dp(8), dp(8));
        menu.addView(menuQr, new LinearLayout.LayoutParams(dp(170), dp(170)));

        menuUrl = new TextView(this);
        menuUrl.setTextColor(Color.WHITE);
        menuUrl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        menuUrl.setTypeface(Typeface.DEFAULT_BOLD);
        menuUrl.setPadding(0, dp(10), 0, dp(16));
        menu.addView(menuUrl);

        LinearLayout items = new LinearLayout(this);
        items.setOrientation(LinearLayout.VERTICAL);
        menuPointer = menuButton("", v -> { hideMenu(); setCursorMode(!cursorMode); });
        menuTrailers = menuButton("", v -> applySetting("trailers", !prefs.getBoolean("trailers", false)));
        menuAdblock = menuButton("", v -> applySetting("adblock", !adBlocker.isEnabled()));
        TextView home = menuButton("Go to Home", v -> { hideMenu(); setCursorMode(false); exitFullscreen(); js("__tv.home()", null); });
        TextView reload = menuButton("Reload", v -> { hideMenu(); reloadFresh(); });
        TextView exit = menuButton("Exit app", v -> finish());
        java.util.List<TextView> buttons = new java.util.ArrayList<>(java.util.Arrays.asList(menuPointer, menuTrailers, menuAdblock, home, reload));
        if (SiteConfig.SITES.length > 1) buttons.add(menuButton("Switch site", v -> {
            SiteConfig.unselect();
            startActivity(new android.content.Intent(this, PickerActivity.class));
            finish();
        }));
        buttons.add(exit);
        for (TextView t : buttons) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.bottomMargin = dp(8);
            items.addView(t, lp);
        }
        ScrollView sv = new ScrollView(this);
        sv.setVerticalScrollBarEnabled(false);
        sv.addView(items);
        menu.addView(sv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        TextView foot = new TextView(this);
        foot.setText("Hold OK = pointer  •  Back = close");
        foot.setTextColor(0xFF888888);
        foot.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        foot.setPadding(0, dp(8), 0, 0);
        menu.addView(foot);

        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(dp(340), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.END);
        menu.setVisibility(View.GONE);
        root.addView(menu, lp);
    }

    private void updateMenuLabels() {
        if (menuPointer == null) return;
        menuPointer.setText("Pointer mode: " + (cursorMode ? "On" : "Off"));
        menuTrailers.setText("Autoplay trailers: " + (prefs.getBoolean("trailers", false) ? "On" : "Off"));
        menuAdblock.setText("Ad & pop-up blocker: " + (adBlocker.isEnabled() ? "On" : "Off") + "  (" + (adBlocker.blockedCount() + popupsBlocked) + " blocked)");
        String url = phoneUrl();
        menuUrl.setText(url != null ? url : "Not connected to a network");
        if (url != null) {
            Bitmap qr = qr(url, dp(154));
            if (qr != null) menuQr.setImageBitmap(qr);
        }
        menuQr.setVisibility(url != null ? View.VISIBLE : View.GONE);
    }

    private void showMenu() {
        updateMenuLabels();
        cursor.releaseAll();
        menu.setVisibility(View.VISIBLE);
        menu.bringToFront();
        web.setFocusable(false);
        menu.setTranslationX(dp(60));
        menu.setAlpha(0f);
        menu.animate().translationX(0).alpha(1f).setDuration(180).start();
        menuPointer.requestFocus();
    }

    private void hideMenu() {
        menu.setVisibility(View.GONE);
        web.setFocusable(true);
        web.requestFocus();
    }

    static Bitmap qr(String text, int size) {
        try {
            Map<EncodeHintType, Object> hints = new EnumMap<>(EncodeHintType.class);
            hints.put(EncodeHintType.MARGIN, 0);
            BitMatrix m = new QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size, hints);
            int w = m.getWidth(), h = m.getHeight();
            int[] px = new int[w * h];
            for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) px[y * w + x] = m.get(x, y) ? Color.BLACK : Color.WHITE;
            return Bitmap.createBitmap(px, w, h, Bitmap.Config.RGB_565);
        } catch (Exception e) {
            return null;
        }
    }

    /** The site needs a modern engine (Chrome 80+). Old boxes may ship an outdated Android System WebView. */
    private void checkWebViewVersion() {
        int major = 0;
        String name = "";
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                android.content.pm.PackageInfo pi = WebView.getCurrentWebViewPackage();
                if (pi != null) { name = pi.packageName; major = Integer.parseInt(pi.versionName.split("\\.")[0]); }
            } else {
                Matcher m = Pattern.compile("Chrome/(\\d+)").matcher(WebSettings.getDefaultUserAgent(this));
                if (m.find()) major = Integer.parseInt(m.group(1));
            }
        } catch (Exception ignored) { }
        Log.i(TAG, "WebView " + name + " major=" + major);
        if (major <= 0 || major >= 85) return;
        final String pkg = name.isEmpty() ? "com.google.android.webview" : name;
        new android.app.AlertDialog.Builder(this)
                .setTitle("Update Android System WebView")
                .setMessage("This TV's web engine is version " + major + ", which is too old for " + SiteConfig.NAME + " (needs 85 or newer). "
                        + "Open the Play Store and update \"Android System WebView\", then reopen " + SiteConfig.NAME + ".")
                .setPositiveButton("Open Play Store", (d, w) -> {
                    try {
                        startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse("market://details?id=" + pkg)));
                    } catch (Exception e) {
                        Toast.makeText(this, "Open Play Store → search \"Android System WebView\" → Update", Toast.LENGTH_LONG).show();
                    }
                })
                .setNegativeButton("Continue anyway", null)
                .show();
    }

    private void toastOnce(String msg) {
        long now = SystemClock.uptimeMillis();
        if (now - lastToastAt < 2500) return;
        lastToastAt = now;
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show();
    }

    /** Version info without Gradle's BuildConfig. */
    static final class BuildConfigInfo {
        static final String VERSION = "1.2.0";
    }
}
