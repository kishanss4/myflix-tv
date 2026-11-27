package com.cinejoy.remote;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

/**
 * CineJoy Remote (phone).
 *
 * Connect screen → finds CineJoy TV apps on the Wi-Fi automatically (mDNS + subnet scan), remembers
 * the last TV and reconnects to it instantly. Remote screen → the remote UI served by the TV app
 * (search, Play on TV, episodes, now-playing controls with audio / subtitles / quality, D-pad,
 * typing, touchpad). The phone's volume buttons change the TV volume.
 */
public class MainActivity extends Activity implements Discovery.Listener {
    private final Handler ui = new Handler(Looper.getMainLooper());
    private SharedPreferences prefs;
    private Discovery discovery;

    private FrameLayout root;
    private ScrollView connectView;
    private LinearLayout tvList;
    private TextView status;
    private ProgressBar spinner;
    private EditText manual;
    private WebView web;

    private String host;
    private int port;
    private boolean connected;
    private int healthFails;
    private long lastVolKey;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("remote", MODE_PRIVATE);
        discovery = new Discovery(this, this);
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        setContentView(root);
        buildConnectView();
        buildWebView();
        showConnect(null);
        tryLastTvThenDiscover();
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
        ui.removeCallbacks(health);
        ui.postDelayed(health, 4000);
    }

    @Override protected void onPause() {
        if (web != null) web.onPause();
        ui.removeCallbacks(health);
        super.onPause();
    }

    @Override protected void onDestroy() {
        discovery.stop();
        ui.removeCallbacksAndMessages(null);
        if (web != null) web.destroy();
        super.onDestroy();
    }

    private int dp(float v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    // ------------------------------------------------------------------
    // Connect screen
    // ------------------------------------------------------------------

    private void buildConnectView() {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(24), dp(48), dp(24), dp(24));

        TextView logo = new TextView(this);
        logo.setText("CineJoy");
        logo.setTextColor(0xFFE50914);
        logo.setTypeface(Typeface.create("sans-serif-condensed", Typeface.BOLD));
        logo.setTextSize(TypedValue.COMPLEX_UNIT_SP, 40);
        col.addView(logo);
        TextView sub = new TextView(this);
        sub.setText("remote");
        sub.setTextColor(0xFF9A9A9A);
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        col.addView(sub);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(0, dp(36), 0, dp(12));
        spinner = new ProgressBar(this);
        row.addView(spinner, new LinearLayout.LayoutParams(dp(22), dp(22)));
        status = new TextView(this);
        status.setTextColor(Color.WHITE);
        status.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        status.setPadding(dp(12), 0, 0, 0);
        row.addView(status);
        col.addView(row);

        tvList = new LinearLayout(this);
        tvList.setOrientation(LinearLayout.VERTICAL);
        col.addView(tvList);

        TextView again = button("Search again", false);
        again.setOnClickListener(v -> startDiscovery());
        LinearLayout.LayoutParams lpA = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lpA.topMargin = dp(8);
        col.addView(again, lpA);

        TextView help = new TextView(this);
        help.setText("Open the CINEJOY app on the TV. The phone and the TV must be on the same Wi-Fi network.\n\n"
                + "Not found? Hold Back on the TV remote: the menu shows the TV's address. Enter it below.");
        help.setTextColor(0xFF9A9A9A);
        help.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        help.setPadding(0, dp(28), 0, dp(12));
        col.addView(help);

        LinearLayout mrow = new LinearLayout(this);
        mrow.setOrientation(LinearLayout.HORIZONTAL);
        manual = new EditText(this);
        manual.setHint("e.g. 192.168.1.20:8080");
        manual.setHintTextColor(0xFF666666);
        manual.setTextColor(Color.WHITE);
        manual.setSingleLine(true);
        manual.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        manual.setImeOptions(EditorInfo.IME_ACTION_GO);
        GradientDrawable fb = new GradientDrawable();
        fb.setColor(0xFF1F1F1F);
        fb.setCornerRadius(dp(10));
        manual.setBackground(fb);
        manual.setPadding(dp(14), dp(12), dp(14), dp(12));
        manual.setOnEditorActionListener((v, id, ev) -> { connectManual(); return true; });
        mrow.addView(manual, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView go = button("Connect", true);
        go.setOnClickListener(v -> connectManual());
        LinearLayout.LayoutParams lpG = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT);
        lpG.leftMargin = dp(8);
        mrow.addView(go, lpG);
        col.addView(mrow);

        connectView = new ScrollView(this);
        connectView.setFillViewport(true);
        connectView.addView(col);
        root.addView(connectView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private TextView button(String text, boolean primary) {
        TextView b = new TextView(this);
        b.setText(text);
        b.setGravity(Gravity.CENTER);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextColor(primary ? Color.BLACK : Color.WHITE);
        b.setPadding(dp(18), dp(14), dp(18), dp(14));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(primary ? Color.WHITE : 0xFF1F1F1F);
        bg.setCornerRadius(dp(10));
        b.setBackground(bg);
        b.setClickable(true);
        return b;
    }

    private void showConnect(String message) {
        connected = false;
        connectView.setVisibility(View.VISIBLE);
        web.setVisibility(View.GONE);
        if (message != null) Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }

    private void tryLastTvThenDiscover() {
        final String lastHost = prefs.getString("host", null);
        final int lastPort = prefs.getInt("port", 8080);
        if (lastHost == null) { startDiscovery(); return; }
        status.setText("Connecting to your TV…");
        spinner.setVisibility(View.VISIBLE);
        new Thread(() -> {
            JSONObject st = Discovery.fetchState(lastHost, lastPort, 1500);
            ui.post(() -> {
                if (st != null && st.has("tv")) connect(lastHost, lastPort);
                else startDiscovery();
            });
        }, "last-tv").start();
    }

    private void startDiscovery() {
        tvList.removeAllViews();
        status.setText("Looking for CINEJOY on your TV…");
        spinner.setVisibility(View.VISIBLE);
        discovery.start();
    }

    @Override public void onTvFound(String name, String h, int p) {
        TextView b = button("📺  " + name + "\n" + h + ":" + p, false);
        b.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        b.setOnClickListener(v -> connect(h, p));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(8);
        tvList.addView(b, lp);
        status.setText(tvList.getChildCount() == 1 ? "Found your TV" : "Found " + tvList.getChildCount() + " TVs. Pick one");
        // One TV and nothing chosen before → connect straight away.
        if (tvList.getChildCount() == 1 && prefs.getString("host", null) == null) {
            ui.postDelayed(() -> { if (!connected && tvList.getChildCount() == 1) connect(h, p); }, 900);
        }
    }

    @Override public void onScanFinished(int found) {
        spinner.setVisibility(View.GONE);
        if (found == 0) status.setText("No TV found. Is CINEJOY open on the TV?");
    }

    private void connectManual() {
        String t = manual.getText().toString().trim().replace("http://", "").replaceAll("/.*$", "");
        if (t.isEmpty()) return;
        String h = t;
        int p = 8080;
        int c = t.lastIndexOf(':');
        if (c > 0) { h = t.substring(0, c); try { p = Integer.parseInt(t.substring(c + 1)); } catch (Exception ignored) { } }
        final String fh = h;
        final int fp = p;
        status.setText("Connecting to " + fh + "…");
        new Thread(() -> {
            JSONObject st = Discovery.fetchState(fh, fp, 2500);
            ui.post(() -> {
                if (st != null && st.has("tv")) connect(fh, fp);
                else Toast.makeText(this, "No CineJoy TV at " + fh + ":" + fp, Toast.LENGTH_LONG).show();
            });
        }, "manual").start();
    }

    // ------------------------------------------------------------------
    // Remote screen
    // ------------------------------------------------------------------

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void buildWebView() {
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        web.addJavascriptInterface(new AppBridge(), "CineJoyApp");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                String h = r.getUrl().getHost();
                return h == null || !h.equals(host); // the remote never leaves the TV's page
            }

            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) {
                    showConnect("Can't reach the TV. Is CINEJOY open on it?");
                    startDiscovery();
                }
            }
        });
        web.setVisibility(View.GONE);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void connect(String h, int p) {
        discovery.stop();
        host = h;
        port = p;
        connected = true;
        healthFails = 0;
        prefs.edit().putString("host", h).putInt("port", p).apply();
        connectView.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        web.loadUrl("http://" + h + ":" + p + "/");
        ui.removeCallbacks(health);
        ui.postDelayed(health, 5000);
    }

    /** Connection watchdog: after ~15 s without an answer, go back to finding the TV. */
    private final Runnable health = new Runnable() {
        @Override public void run() {
            if (!connected) return;
            final String h = host;
            final int p = port;
            new Thread(() -> {
                JSONObject st = Discovery.fetchState(h, p, 2500);
                ui.post(() -> {
                    if (!connected || !h.equals(host)) return;
                    healthFails = st != null ? 0 : healthFails + 1;
                    if (healthFails >= 3) {
                        showConnect("Lost the connection to the TV");
                        tryLastTvThenDiscover();
                    } else {
                        ui.postDelayed(health, 5000);
                    }
                });
            }, "health").start();
        }
    };

    private final class AppBridge {
        @JavascriptInterface public void switchTv() {
            ui.post(() -> {
                prefs.edit().remove("host").apply();
                showConnect(null);
                startDiscovery();
            });
        }
    }

    // ------------------------------------------------------------------
    // Keys
    // ------------------------------------------------------------------

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int code = e.getKeyCode();
        if (connected && (code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN)) {
            // Phone volume buttons → TV volume.
            if (e.getAction() == KeyEvent.ACTION_DOWN) {
                long now = SystemClock.uptimeMillis();
                if (now - lastVolKey > 120) {
                    lastVolKey = now;
                    Discovery.sendCommand(host, port, "{\"cmd\":\"key\",\"key\":\"" + (code == KeyEvent.KEYCODE_VOLUME_UP ? "volup" : "voldown") + "\"}");
                }
            }
            return true;
        }
        return super.dispatchKeyEvent(e);
    }

    @Override
    public void onBackPressed() {
        if (connected) {
            web.evaluateJavascript("(window.__phoneBack && window.__phoneBack()) ? 'yes' : 'no'", r -> {
                if (r == null || !r.contains("yes")) moveTaskToBack(true);
            });
            return;
        }
        super.onBackPressed();
    }
}
