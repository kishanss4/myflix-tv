package com.cinejoy.tv;

import android.content.res.AssetManager;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * Tiny HTTP/1.1 server for the phone remote (no dependencies).
 *
 *   GET  /                → phone web app (assets/phone)
 *   GET  /api/state       → what the TV is showing
 *   POST /api/cmd         → {"cmd": "key"|"open"|"search"|"text"|"pointer"|"click"|"scroll"|"setting"|"reload", ...}
 *
 * Only devices on the local network may connect (private / link-local / loopback addresses).
 */
final class RemoteServer {
    private static final String TAG = "CineJoyRemote";
    static final int FIRST_PORT = 8080;

    interface Handler {
        /** Called on a server thread; implementation must hop to the UI thread itself. */
        String command(JSONObject cmd);
        String stateJson();
        /** Player command for the phone (blocking until the player answers). */
        String player(JSONObject req);
    }

    private final AssetManager assets;
    private final Handler handler;
    private volatile ServerSocket server;
    private volatile int port = -1;
    private final ExecutorService pool = new ThreadPoolExecutor(2, 24, 30, TimeUnit.SECONDS, new SynchronousQueue<>(),
            r -> { Thread t = new Thread(r, "remote-http"); t.setDaemon(true); return t; },
            new ThreadPoolExecutor.DiscardPolicy());

    RemoteServer(AssetManager assets, Handler handler) {
        this.assets = assets;
        this.handler = handler;
    }

    int port() { return port; }

    void start() {
        Thread t = new Thread(() -> {
            for (int p = FIRST_PORT; p < FIRST_PORT + 12; p++) {
                try {
                    ServerSocket s = new ServerSocket();
                    s.setReuseAddress(true);
                    s.bind(new InetSocketAddress(p), 32);
                    server = s;
                    port = p;
                    break;
                } catch (IOException e) {
                    Log.w(TAG, "port " + p + " busy");
                }
            }
            if (server == null) return;
            Log.i(TAG, "phone remote on port " + port);
            while (!server.isClosed()) {
                try {
                    final Socket c = server.accept();
                    pool.execute(() -> serve(c));
                } catch (IOException e) {
                    if (server.isClosed()) break;
                }
            }
        }, "remote-accept");
        t.setDaemon(true);
        t.start();
    }

    void stop() {
        try { if (server != null) server.close(); } catch (IOException ignored) { }
        pool.shutdownNow();
    }

    // ------------------------------------------------------------------

    private static boolean allowed(InetAddress a) {
        if (a == null) return false;
        if (a.isLoopbackAddress() || a.isSiteLocalAddress() || a.isLinkLocalAddress()) return true;
        if (a instanceof Inet6Address) {
            byte b0 = a.getAddress()[0];
            return (b0 & 0xfe) == 0xfc; // fc00::/7 unique-local
        }
        byte[] b = a.getAddress();
        return b.length == 4 && (b[0] & 0xff) == 100 && (b[1] & 0xc0) == 64; // 100.64/10 (CGNAT / some mesh Wi-Fi)
    }

    private void serve(Socket sock) {
        try (Socket s = sock) {
            s.setSoTimeout(20000);
            s.setTcpNoDelay(true);
            InputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = s.getOutputStream();
            if (!allowed(s.getInetAddress())) {
                respond(out, 403, "text/plain", "Only devices on your home network can use the remote.".getBytes(StandardCharsets.UTF_8), false);
                return;
            }
            while (true) {
                String requestLine = readLine(in);
                if (requestLine == null || requestLine.isEmpty()) return;
                String[] parts = requestLine.split(" ");
                if (parts.length < 2) return;
                String method = parts[0], target = parts[1];
                int contentLength = 0;
                boolean keepAlive = !requestLine.endsWith("HTTP/1.0");
                String line;
                while ((line = readLine(in)) != null && !line.isEmpty()) {
                    int c = line.indexOf(':');
                    if (c <= 0) continue;
                    String k = line.substring(0, c).trim().toLowerCase(Locale.ROOT), v = line.substring(c + 1).trim();
                    if (k.equals("content-length")) contentLength = Math.min(64 * 1024, Integer.parseInt(v));
                    else if (k.equals("connection")) keepAlive = !v.equalsIgnoreCase("close");
                }
                byte[] body = new byte[contentLength];
                int read = 0;
                while (read < contentLength) {
                    int n = in.read(body, read, contentLength - read);
                    if (n < 0) return;
                    read += n;
                }
                route(out, method, target, body, keepAlive);
                if (!keepAlive) return;
            }
        } catch (SocketTimeoutException ignored) {
            // idle keep-alive connection
        } catch (Exception e) {
            Log.d(TAG, "client error: " + e);
        }
    }

    private void route(OutputStream out, String method, String target, byte[] body, boolean keepAlive) throws IOException {
        String path = target;
        int q = path.indexOf('?');
        if (q >= 0) path = path.substring(0, q);

        if (method.equals("OPTIONS")) { respond(out, 204, "text/plain", new byte[0], keepAlive); return; } // CORS preflight
        if (path.equals("/api/player")) {
            String res;
            try { res = handler.player(new JSONObject(new String(body, StandardCharsets.UTF_8))); }
            catch (Exception e) { res = "{\"ok\":false,\"error\":\"bad request\"}"; }
            respond(out, 200, "application/json", res.getBytes(StandardCharsets.UTF_8), keepAlive);
            return;
        }
        if (path.equals("/api/state")) {
            respond(out, 200, "application/json", handler.stateJson().getBytes(StandardCharsets.UTF_8), keepAlive);
            return;
        }
        if (path.equals("/api/cmd")) {
            if (!method.equals("POST")) { respond(out, 405, "text/plain", new byte[0], keepAlive); return; }
            String res;
            try {
                res = handler.command(new JSONObject(new String(body, StandardCharsets.UTF_8)));
            } catch (Exception e) {
                res = "{\"ok\":false,\"error\":\"bad request\"}";
            }
            respond(out, 200, "application/json", res.getBytes(StandardCharsets.UTF_8), keepAlive);
            return;
        }
        if (path.equals("/") || path.isEmpty()) path = "/index.html";
        if (path.contains("..")) { respond(out, 400, "text/plain", new byte[0], keepAlive); return; }
        try (InputStream a = assets.open("phone" + path)) {
            respond(out, 200, mime(path), PageInterceptor.readAll(a), keepAlive);
        } catch (IOException e) {
            respond(out, 404, "text/plain", "Not found".getBytes(StandardCharsets.UTF_8), keepAlive);
        }
    }

    private static String mime(String p) {
        if (p.endsWith(".html")) return "text/html; charset=utf-8";
        if (p.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }

    private static void respond(OutputStream out, int code, String type, byte[] body, boolean keepAlive) throws IOException {
        String status = code == 200 ? "OK" : code == 204 ? "No Content" : code == 404 ? "Not Found" : code == 403 ? "Forbidden" : "Error";
        String head = "HTTP/1.1 " + code + " " + status + "\r\n" +
                "Content-Type: " + type + "\r\n" +
                "Content-Length: " + body.length + "\r\n" +
                "Cache-Control: no-store\r\n" +
                "Access-Control-Allow-Origin: *\r\n" +
                "Access-Control-Allow-Headers: Content-Type\r\n" +
                "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n" +
                "Connection: " + (keepAlive ? "keep-alive" : "close") + "\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.ISO_8859_1));
        out.write(body);
        out.flush();
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream(128);
        int c;
        while ((c = in.read()) >= 0) {
            if (c == '\n') break;
            if (c != '\r') b.write(c);
            if (b.size() > 8192) throw new IOException("header too long");
        }
        if (c < 0 && b.size() == 0) return null;
        return b.toString("ISO-8859-1");
    }

    /** Best LAN IPv4 address of this TV (Wi-Fi or Ethernet), or null when offline. */
    static String lanAddress() {
        String fallback = null;
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback() || ni.isVirtual()) continue;
                String name = ni.getName().toLowerCase(Locale.ROOT);
                if (name.startsWith("docker") || name.startsWith("tun") || name.startsWith("rmnet") || name.startsWith("dummy")) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (!(a instanceof Inet4Address) || a.isLoopbackAddress()) continue;
                    if (a.isSiteLocalAddress()) {
                        if (name.startsWith("wlan") || name.startsWith("eth")) return a.getHostAddress();
                        if (fallback == null) fallback = a.getHostAddress();
                    }
                }
            }
        } catch (Exception ignored) { }
        return fallback;
    }

    static String quote(String s) { return JSONObject.quote(s == null ? "" : s); }
}
