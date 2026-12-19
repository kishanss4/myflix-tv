package com.netout.tv;

import android.content.res.AssetManager;
import android.util.Log;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Domain-based ad / tracker / pop-under blocker (same idea as AdAway / Blokada / Pi-hole).
 *
 * Lists (assets/adblock):
 *   hosts.txt  – StevenBlack unified hosts list (~80k ad, tracking and malware domains)
 * plus SiteConfig.BLOCK_EXTRA (block_extra in the site config).
 *
 * A host is blocked if it or any parent domain is listed (ads.foo.com matches foo.com),
 * unless it or a parent domain is in SiteConfig.ALLOW (hosts the site needs to work).
 * Loading happens on a background thread; until then only the custom list is active.
 */
final class AdBlocker {
    private static final String TAG = "NetOutAdBlock";

    private volatile Set<String> blocked = new HashSet<>();
    private final Set<String> allow = new HashSet<>();
    private final AtomicInteger blockedCount = new AtomicInteger();
    private volatile boolean enabled = true;

    AdBlocker(final AssetManager assets) {
        for (String a : SiteConfig.ALLOW) allow.add(a);
        final Set<String> custom = new HashSet<>();
        for (String d : SiteConfig.BLOCK_EXTRA) custom.add(d.toLowerCase(Locale.ROOT));
        blocked = custom;
        Thread t = new Thread(() -> {
            long t0 = System.currentTimeMillis();
            Set<String> all = new HashSet<>(100_000);
            readList(assets, "adblock/hosts.txt", all);
            all.addAll(custom);
            blocked = all;
            Log.i(TAG, "loaded " + all.size() + " blocked domains in " + (System.currentTimeMillis() - t0) + " ms");
        }, "adblock-load");
        t.setPriority(Thread.MIN_PRIORITY);
        t.start();
    }

    private static void readList(AssetManager assets, String path, Set<String> into) {
        try (BufferedReader r = new BufferedReader(new InputStreamReader(assets.open(path), StandardCharsets.UTF_8), 1 << 16)) {
            String line;
            while ((line = r.readLine()) != null) {
                line = line.trim();
                if (line.isEmpty() || line.charAt(0) == '#') continue;
                int sp = line.indexOf(' ');
                if (sp > 0) line = line.substring(sp + 1).trim(); // tolerate "0.0.0.0 host" format
                into.add(line.toLowerCase(Locale.ROOT));
            }
        } catch (Exception e) {
            Log.w(TAG, "cannot read " + path, e);
        }
    }

    void setEnabled(boolean on) { enabled = on; }
    boolean isEnabled() { return enabled; }
    int blockedCount() { return blockedCount.get(); }

    /** True if requests to this host must be dropped. */
    boolean isBlocked(String host) {
        if (!enabled || host == null || host.isEmpty()) return false;
        host = host.toLowerCase(Locale.ROOT);
        if (matches(allow, host)) return false;
        if (matches(blocked, host)) {
            blockedCount.incrementAndGet();
            return true;
        }
        return false;
    }

    private static boolean matches(Set<String> set, String host) {
        String h = host;
        while (true) {
            if (set.contains(h)) return true;
            int dot = h.indexOf('.');
            if (dot < 0 || dot == h.length() - 1) return false;
            h = h.substring(dot + 1);
            if (h.indexOf('.') < 0) return false; // stop at the bare TLD
        }
    }
}
