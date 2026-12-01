// The reader's appearance: their colour (a Bloom preset, Mention's `blue` until they choose) and
// their scheme (the system's unless they pinned one), as React Native's `useAccountThemeSync` keeps
// them. Signed out it is Mention's default; the account's theme writes it once sign-in lands.
package org.mention.app.native_

import android.content.Context
import so.oxy.bloom.ui.BloomPresets

data class Look(val preset: String, val dark: Boolean?)

object Appearance {
  /** Mention's colour for a reader who has not chosen one (`APP_DEFAULT_COLOR_PRESET`). */
  const val DEFAULT_PRESET = "blue"
  private const val STORE = "mention.appearance"

  fun read(context: Context): Look {
    val prefs = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)
    val preset = prefs.getString("preset", null)?.takeIf { it in BloomPresets.names } ?: DEFAULT_PRESET
    val dark = when (prefs.getString("scheme", null)) {
      "dark" -> true
      "light" -> false
      else -> null
    }
    return Look(preset, dark)
  }

  fun write(context: Context, preset: String?, scheme: String?) {
    val edit = context.getSharedPreferences(STORE, Context.MODE_PRIVATE).edit()
    if (preset != null) edit.putString("preset", preset)
    if (scheme != null) edit.putString("scheme", scheme)
    edit.apply()
  }
}
