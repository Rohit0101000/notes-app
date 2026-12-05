package com.rohit.notes;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.view.View;
import android.widget.RemoteViews;
import org.json.JSONArray;
import org.json.JSONObject;

/** Home screen widget: quick buttons for a new note, voice and drawing, plus your pinned notes. */
public class NotesWidget extends AppWidgetProvider {
    static final String PREFS = "notes_widget";
    static final String KEY = "json";
    private static final int[] ROWS = { R.id.row0, R.id.row1, R.id.row2, R.id.row3, R.id.row4, R.id.row5 };
    private static final int[] DOTS = { R.id.dot0, R.id.dot1, R.id.dot2, R.id.dot3, R.id.dot4, R.id.dot5 };
    private static final int[] TITLES = { R.id.title0, R.id.title1, R.id.title2, R.id.title3, R.id.title4, R.id.title5 };

    static void refreshAll(Context ctx) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
        int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, NotesWidget.class));
        for (int id : ids) update(ctx, mgr, id);
    }

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        for (int id : ids) update(ctx, mgr, id);
    }

    private static PendingIntent link(Context ctx, String path, int code) {
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("com.rohit.notes://" + path));
        i.setClass(ctx, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(ctx, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static int colorFor(String c) {
        switch (c) {
            case "sand": return 0xFFF1E2C6;
            case "peach": return 0xFFF9C9A9;
            case "rose": return 0xFFF6BCCB;
            case "lilac": return 0xFFD6C8F7;
            case "sky": return 0xFFBCDCF6;
            case "mint": return 0xFFC2E8D2;
            case "lemon": return 0xFFF4E9A3;
            default: return 0xFFFFC83D;
        }
    }

    static void update(Context ctx, AppWidgetManager mgr, int widgetId) {
        RemoteViews v = new RemoteViews(ctx.getPackageName(), R.layout.widget_notes);
        v.setOnClickPendingIntent(R.id.w_title, link(ctx, "home", 1));
        v.setOnClickPendingIntent(R.id.w_new, link(ctx, "new", 2));
        v.setOnClickPendingIntent(R.id.w_voice, link(ctx, "voice", 3));
        v.setOnClickPendingIntent(R.id.w_draw, link(ctx, "draw", 4));
        v.setOnClickPendingIntent(R.id.w_empty, link(ctx, "home", 1));

        boolean locked = false;
        JSONArray pinned = new JSONArray();
        try {
            JSONObject o = new JSONObject(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "{}"));
            locked = o.optBoolean("locked", false);
            JSONArray a = o.optJSONArray("pinned");
            if (a != null) pinned = a;
        } catch (Exception ignored) {}

        int shown = locked ? 0 : Math.min(pinned.length(), ROWS.length);
        for (int i = 0; i < ROWS.length; i++) {
            if (i < shown) {
                JSONObject n = pinned.optJSONObject(i);
                v.setViewVisibility(ROWS[i], View.VISIBLE);
                v.setTextViewText(TITLES[i], n.optString("title", "Untitled"));
                v.setInt(DOTS[i], "setColorFilter", colorFor(n.optString("color", "none")));
                v.setOnClickPendingIntent(ROWS[i], link(ctx, "note/" + Uri.encode(n.optString("id")), 100 + i));
            } else {
                v.setViewVisibility(ROWS[i], View.GONE);
            }
        }
        v.setViewVisibility(R.id.w_empty, shown == 0 ? View.VISIBLE : View.GONE);
        v.setTextViewText(R.id.w_empty, locked ? "Notes are locked. Tap to open." : "Pin a note and it shows up here.");
        mgr.updateAppWidget(widgetId, v);
    }
}
