package com.cinejoy.remote;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Finds CineJoy TV apps on the local network, two ways at once:
 *  1. mDNS / DNS-SD: the TV app announces "_CineJoyTV._tcp" (instant on most routers)
 *  2. a quick scan of the phone's /24 subnet on ports 8080-8083 (works where multicast is blocked)
 * Every candidate is confirmed with GET /api/state before it is reported.
 */
final class Discovery {
    private static final String TAG = "CineJoyDiscovery";
    static final String SERVICE_TYPE = "_CineJoyTV._tcp.";

    interface Listener {
        void onTvFound(String name, String host, int port);
        void onScanFinished(int found);
    }

    private final Context ctx;
    private final Listener listener;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Set<String> reported = Collections.synchronizedSet(new HashSet<>());
    private ExecutorService pool;
    private NsdManager nsd;
    private NsdManager.DiscoveryListener nsdListener;
    private WifiManager.MulticastLock lock;
    private final ArrayDeque<NsdServiceInfo> resolveQueue = new ArrayDeque<>();
    private boolean resolving;
    private volatile boolean running;

    Discovery(Context ctx, Listener listener) {
        this.ctx = ctx.getApplicationContext();
        this.listener = listener;
    }

    void start() {
        stop();
        running = true;
        reported.clear();
        pool = Executors.newFixedThreadPool(48);
        startNsd();
        startSubnetScan();
    }

    void stop() {
        running = false;
        if (nsd != null && nsdListener != null) {
            try { nsd.stopServiceDiscovery(nsdListener); } catch (Exception ignored) { }
        }
        nsdListener = null;
        if (lock != null && lock.isHeld()) { try { lock.release(); } catch (Exception ignored) { } }
        if (pool != null) pool.shutdownNow();
        synchronized (resolveQueue) { resolveQueue.clear(); resolving = false; }
    }

    // ---------------- mDNS ----------------

    private void startNsd() {
        try {
            WifiManager wm = (WifiManager) ctx.getSystemService(Context.WIFI_SERVICE);
            if (wm != null) { lock = wm.createMulticastLock("CINEJOY-discovery"); lock.setReferenceCounted(false); lock.acquire(); }
        } catch (Exception e) { Log.d(TAG, "multicast lock: " + e); }
        try {
            nsd = (NsdManager) ctx.getSystemService(Context.NSD_SERVICE);
            nsdListener = new NsdManager.DiscoveryListener() {
                @Override public void onStartDiscoveryFailed(String t, int e) { Log.d(TAG, "nsd start failed " + e); }
                @Override public void onStopDiscoveryFailed(String t, int e) { }
                @Override public void onDiscoveryStarted(String t) { }
                @Override public void onDiscoveryStopped(String t) { }
                @Override public void onServiceLost(NsdServiceInfo s) { }
                @Override public void onServiceFound(NsdServiceInfo s) {
                    if (s.getServiceType() != null && s.getServiceType().contains("_CineJoyTV")) {
                        synchronized (resolveQueue) { resolveQueue.add(s); }
                        resolveNext();
                    }
                }
            };
            nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, nsdListener);
        } catch (Exception e) {
            Log.d(TAG, "nsd: " + e);
        }
    }

    /** NsdManager resolves one service at a time on older Android versions. */
    private void resolveNext() {
        final NsdServiceInfo next;
        synchronized (resolveQueue) {
            if (resolving || resolveQueue.isEmpty() || !running) return;
            resolving = true;
            next = resolveQueue.poll();
        }
        try {
            nsd.resolveService(next, new NsdManager.ResolveListener() {
                @Override public void onResolveFailed(NsdServiceInfo s, int e) { done(); }
                @Override public void onServiceResolved(NsdServiceInfo s) {
                    InetAddress h = s.getHost();
                    if (h != null) probeAsync(h.getHostAddress(), s.getPort(), s.getServiceName());
                    done();
                }
                private void done() { synchronized (resolveQueue) { resolving = false; } resolveNext(); }
            });
        } catch (Exception e) {
            synchronized (resolveQueue) { resolving = false; }
        }
    }

    // ---------------- subnet scan ----------------

    private void startSubnetScan() {
        final int[] own = ownIpv4();
        if (own == null) { ui.postDelayed(() -> listener.onScanFinished(reported.size()), 4000); return; }
        final int base = own[0] & 0xFFFFFF00;
        final AtomicInteger left = new AtomicInteger(254 * 4);
        for (int port = 8080; port <= 8083; port++) {
            for (int i = 1; i <= 254; i++) {
                final int ip = base | i, p = port;
                if (ip == own[0]) { if (left.decrementAndGet() == 0) finish(); continue; }
                try {
                    pool.execute(() -> {
                        if (running) probe(toStr(ip), p, null, 450);
                        if (left.decrementAndGet() == 0) finish();
                    });
                } catch (Exception e) {
                    return; // pool shut down
                }
            }
        }
    }

    private void finish() { ui.post(() -> { if (running) listener.onScanFinished(reported.size()); }); }

    private int[] ownIpv4() {
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            Network n = cm.getActiveNetwork();
            LinkProperties lp = n == null ? null : cm.getLinkProperties(n);
            if (lp == null) return null;
            for (LinkAddress la : lp.getLinkAddresses()) {
                if (la.getAddress() instanceof Inet4Address && la.getAddress().isSiteLocalAddress()) {
                    byte[] b = la.getAddress().getAddress();
                    return new int[]{((b[0] & 0xff) << 24) | ((b[1] & 0xff) << 16) | ((b[2] & 0xff) << 8) | (b[3] & 0xff), la.getPrefixLength()};
                }
            }
        } catch (Exception e) {
            Log.d(TAG, "own ip: " + e);
        }
        return null;
    }

    private static String toStr(int ip) {
        return ((ip >>> 24) & 0xff) + "." + ((ip >>> 16) & 0xff) + "." + ((ip >>> 8) & 0xff) + "." + (ip & 0xff);
    }

    // ---------------- probing ----------------

    private void probeAsync(final String host, final int port, final String name) {
        try { pool.execute(() -> probe(host, port, name, 2500)); } catch (Exception ignored) { }
    }

    /** Confirms a CineJoy TV at host:port and reports it (once). */
    private void probe(String host, int port, String nsdName, int timeoutMs) {
        String key = host + ":" + port;
        if (reported.contains(key)) return;
        JSONObject st = fetchState(host, port, timeoutMs);
        if (st == null || !st.has("tv")) return;
        if (!reported.add(key)) return;
        String device = st.optString("device", "");
        String name = nsdName != null ? nsdName : ("CineJoy TV" + (device.isEmpty() ? "" : " (" + device.trim() + ")"));
        ui.post(() -> { if (running) listener.onTvFound(name, host, port); });
    }

    /** GET http://host:port/api/state → JSON, or null. Used by the activity for health checks too. */
    static JSONObject fetchState(String host, int port, int timeoutMs) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL("http://" + host + ":" + port + "/api/state").openConnection();
            c.setConnectTimeout(timeoutMs);
            c.setReadTimeout(timeoutMs + 1000);
            c.setUseCaches(false);
            if (c.getResponseCode() != 200) return null;
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                int n;
                while ((n = in.read(buf)) > 0 && bo.size() < 256 * 1024) bo.write(buf, 0, n);
                return new JSONObject(bo.toString("UTF-8"));
            }
        } catch (Exception e) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** POST /api/cmd (fire and forget, background thread). */
    static void sendCommand(final String host, final int port, final String json) {
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL("http://" + host + ":" + port + "/api/cmd").openConnection();
                c.setConnectTimeout(2000);
                c.setReadTimeout(3000);
                c.setDoOutput(true);
                c.setRequestMethod("POST");
                c.setRequestProperty("Content-Type", "application/json");
                c.getOutputStream().write(json.getBytes("UTF-8"));
                c.getResponseCode();
            } catch (Exception ignored) {
            } finally {
                if (c != null) c.disconnect();
            }
        }, "send-cmd").start();
    }
}
