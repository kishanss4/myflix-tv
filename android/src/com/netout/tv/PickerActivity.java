package com.netout.tv;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * "Choose a site" screen for APKs built from a bundle config: one tile per site, driven by the
 * D-pad or touch. The last choice starts focused, so OK goes straight back to it.
 */
public class PickerActivity extends Activity {
    private static final int[] COLORS = { 0xFFE50914, 0xFF2D7FF9, 0xFF1DB954, 0xFFF5A623, 0xFF8E44AD, 0xFF00A8A8 };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);

        LinearLayout screen = new LinearLayout(this);
        screen.setOrientation(LinearLayout.VERTICAL);
        screen.setGravity(Gravity.CENTER);
        screen.setBackgroundColor(Color.BLACK);

        TextView heading = label("Choose a site", 30);
        heading.setPadding(0, 0, 0, dp(32));
        screen.addView(heading);

        LinearLayout row = new LinearLayout(this);
        row.setClipChildren(false);
        row.setClipToPadding(false);
        row.setPadding(dp(32), dp(16), dp(32), dp(16));
        int last = getSharedPreferences("netout", MODE_PRIVATE).getInt("site", 0);
        if (last < 0 || last >= SiteConfig.SITES.length) last = 0;
        View focus = null;
        for (int i = 0; i < SiteConfig.SITES.length; i++) {
            View tile = tile(i);
            row.addView(tile);
            if (i == last) focus = tile;
        }

        HorizontalScrollView scroller = new HorizontalScrollView(this);
        scroller.setHorizontalScrollBarEnabled(false);
        scroller.setClipChildren(false);
        scroller.addView(row);
        screen.addView(scroller, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        setContentView(screen);
        if (focus != null) focus.requestFocus();
    }

    private View tile(final int index) {
        String title = SiteConfig.SITES[index];
        LinearLayout tile = new LinearLayout(this);
        tile.setOrientation(LinearLayout.VERTICAL);
        tile.setGravity(Gravity.CENTER_HORIZONTAL);
        tile.setPadding(dp(14), 0, dp(14), 0);
        tile.setFocusable(true);
        tile.setClickable(true);

        final TextView face = label(title.substring(0, 1).toUpperCase(java.util.Locale.ROOT), 56);
        final GradientDrawable bg = new GradientDrawable();
        bg.setColor(COLORS[index % COLORS.length]);
        bg.setCornerRadius(dp(10));
        face.setBackground(bg);
        tile.addView(face, new LinearLayout.LayoutParams(dp(140), dp(140)));

        final TextView name = label(title, 18);
        name.setTextColor(0xFF999999);
        name.setPadding(0, dp(12), 0, 0);
        tile.addView(name);

        tile.setOnFocusChangeListener((v, focused) -> {
            v.animate().scaleX(focused ? 1.12f : 1f).scaleY(focused ? 1.12f : 1f).setDuration(120).start();
            bg.setStroke(focused ? dp(4) : 0, Color.WHITE);
            name.setTextColor(focused ? Color.WHITE : 0xFF999999);
        });
        tile.setOnClickListener(v -> {
            getSharedPreferences("netout", MODE_PRIVATE).edit().putInt("site", index).apply();
            SiteConfig.select(index);
            startActivity(new Intent(this, MainActivity.class));
            finish();
        });
        return tile;
    }

    private TextView label(String text, int sp) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(Color.WHITE);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setGravity(Gravity.CENTER);
        return t;
    }

    private int dp(float v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
