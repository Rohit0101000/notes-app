package com.rohit.notes;

import android.content.Context;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Lets the web app hand the pinned notes to the home screen widget. */
@CapacitorPlugin(name = "NotesWidget")
public class WidgetPlugin extends Plugin {
    @PluginMethod
    public void update(PluginCall call) {
        String json = call.getString("json", "{}");
        Context ctx = getContext();
        ctx.getSharedPreferences(NotesWidget.PREFS, Context.MODE_PRIVATE).edit().putString(NotesWidget.KEY, json).apply();
        NotesWidget.refreshAll(ctx);
        call.resolve();
    }
}
