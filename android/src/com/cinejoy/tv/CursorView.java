package com.cinejoy.tv;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.os.SystemClock;
import android.view.View;

/**
 * "Pointer mode": an on-screen mouse pointer driven by the D-pad (alternate navigation that works
 * on anything, including third-party players and ads' close buttons). Movement accelerates while a
 * direction is held, runs on the display frame clock (smooth), and pushes the page when it reaches
 * an edge. The activity turns positions into hover / tap / wheel events for the WebView.
 */
final class CursorView extends View {
    interface Listener {
        void onPointerMoved(float x, float y);
        void onEdgeScroll(float x, float y, int dx, int dy);
    }

    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path arrow = new Path();
    private final float density;
    private Listener listener;

    private float x = -1, y = -1;
    private boolean up, down, left, right;
    private long pressStart;
    private long lastFrame;
    private long lastEdgeScroll;
    private boolean running;
    private float clickPulse; // 0..1 animation after a click

    CursorView(Context ctx) {
        super(ctx);
        density = getResources().getDisplayMetrics().density;
        fill.setColor(Color.WHITE);
        stroke.setColor(0xCC000000);
        stroke.setStyle(Paint.Style.STROKE);
        stroke.setStrokeWidth(2.2f * density);
        stroke.setStrokeJoin(Paint.Join.ROUND);
        ring.setColor(0xAAFFFFFF);
        ring.setStyle(Paint.Style.STROKE);
        ring.setStrokeWidth(3 * density);
        float s = density * 1.25f;
        arrow.moveTo(0, 0);
        arrow.lineTo(0, 22 * s);
        arrow.lineTo(6 * s, 16.5f * s);
        arrow.lineTo(10.5f * s, 26 * s);
        arrow.lineTo(14 * s, 24.5f * s);
        arrow.lineTo(9.5f * s, 15 * s);
        arrow.lineTo(17 * s, 15 * s);
        arrow.close();
        setWillNotDraw(false);
        setFocusable(false);
    }

    void setListener(Listener l) { listener = l; }
    float pointerX() { return x; }
    float pointerY() { return y; }

    void center() {
        if (getWidth() > 0) { x = getWidth() / 2f; y = getHeight() / 2f; invalidate(); }
    }

    void press(String dir) {
        if (x < 0) center();
        boolean was = up || down || left || right;
        switch (dir) {
            case "up": up = true; break;
            case "down": down = true; break;
            case "left": left = true; break;
            case "right": right = true; break;
        }
        if (!was) { pressStart = SystemClock.uptimeMillis(); step(1); }
        startLoop();
    }

    void release(String dir) {
        switch (dir) {
            case "up": up = false; break;
            case "down": down = false; break;
            case "left": left = false; break;
            case "right": right = false; break;
        }
    }

    void releaseAll() { up = down = left = right = false; }

    /** Relative move (phone touchpad). */
    void moveBy(float dx, float dy) {
        if (x < 0) center();
        moveTo(x + dx, y + dy, dx, dy);
    }

    void pulse() {
        clickPulse = 1f;
        startLoop();
    }

    private void startLoop() {
        if (running) return;
        running = true;
        lastFrame = SystemClock.uptimeMillis();
        postOnAnimation(tick);
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            long now = SystemClock.uptimeMillis();
            float frames = Math.min(3f, (now - lastFrame) / 16.67f);
            lastFrame = now;
            boolean moving = up || down || left || right;
            if (moving) step(frames);
            if (clickPulse > 0) { clickPulse = Math.max(0, clickPulse - 0.08f * frames); invalidate(); }
            if (moving || clickPulse > 0) postOnAnimation(this);
            else running = false;
        }
    };

    private void step(float frames) {
        float held = (SystemClock.uptimeMillis() - pressStart) / 1000f;
        // ~4 px/frame at first for precision, ramps to ~24 px/frame (1080p) after ~0.7 s.
        float speed = density * (2f + Math.min(1f, held / 0.7f) * 10f) * frames;
        float dx = (right ? speed : 0) - (left ? speed : 0);
        float dy = (down ? speed : 0) - (up ? speed : 0);
        moveTo(x + dx, y + dy, dx, dy);
    }

    private void moveTo(float nx, float ny, float dx, float dy) {
        int w = getWidth(), h = getHeight();
        if (w == 0) return;
        float cx = Math.max(0, Math.min(w - 1, nx)), cy = Math.max(0, Math.min(h - 1, ny));
        // Pushing against the top / bottom edge scrolls whatever is under the pointer.
        long now = SystemClock.uptimeMillis();
        int edgeY = (ny < 1 && dy < 0) ? -1 : (ny > h - 2 && dy > 0) ? 1 : 0;
        int edgeX = (nx < 1 && dx < 0) ? -1 : (nx > w - 2 && dx > 0) ? 1 : 0;
        if ((edgeX != 0 || edgeY != 0) && now - lastEdgeScroll > 60 && listener != null) {
            lastEdgeScroll = now;
            listener.onEdgeScroll(cx, cy, edgeX, edgeY);
        }
        x = cx; y = cy;
        invalidate();
        if (listener != null) listener.onPointerMoved(x, y);
    }

    @Override protected void onSizeChanged(int w, int h, int ow, int oh) {
        if (x < 0 || x > w || y > h) { x = w / 2f; y = h / 2f; }
    }

    @Override protected void onDraw(Canvas c) {
        if (x < 0) return;
        if (clickPulse > 0) {
            ring.setAlpha((int) (170 * clickPulse));
            c.drawCircle(x, y, density * (10 + 18 * (1 - clickPulse)), ring);
        }
        c.save();
        c.translate(x, y);
        c.drawPath(arrow, fill);
        c.drawPath(arrow, stroke);
        c.restore();
    }
}
