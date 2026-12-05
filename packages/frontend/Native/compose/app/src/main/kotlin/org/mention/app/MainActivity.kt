// Mention on Android (Bloom ADR 0004, N-P2): the app's root is Bloom's Compose runtime drawing the
// app's `NativeApp` (`MentionApp` with the Clips island) (its NavigationStack and screens, compiled from `.bloom`). No React Native,
// no Hermes, no JavaScript engine.
package org.mention.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.ui.graphics.toArgb
import bloom.mention.mentionnative.NativeApp
import so.oxy.bloom.ui.BloomPresets
import so.oxy.bloom.ui.BloomThemeProvider
import so.oxy.bloom.ui.Navigation

class MainActivity : ComponentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // The strings the screens ask for by key (`Resources/Localizable`, bundled as assets), registered before the first frame.
    so.oxy.bloom.std.registerBundledCatalogs(assets)
    keepAppearance(intent)
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // A deep link that started the app opens its route as the stack starts (`mention://@nate`, `mention://p/<id>`).
    if (savedInstanceState == null) intent?.data?.let { Navigation.open(it) }
    setContent {
      val look = Appearance.read(this)
      val dark = look.dark ?: isSystemInDarkTheme()
      val palette = BloomPresets.palette(look.preset, dark)
      // Mention's page is its panel's surface (`card`): the shell's page and the status bar's band
      // are that fill, and every lens samples it. A sheet keeps the theme's background, as Bloom's
      // sheets draw on it.
      val page = palette?.card?.let { mapOf("page" to (it.toArgb().toLong() and 0xFFFFFFFFL)) }
      BloomThemeProvider(preset = look.preset, dark = dark, colors = page) { NativeApp() }
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    intent.data?.let { Navigation.open(it) }
    if (keepAppearance(intent)) recreate()
  }

  // A preview of a reader's appearance (`--es colorPreset <name> --es scheme dark|light|system`),
  // kept until the next one: what the signed-in reader's account theme sets once sign-in lands.
  private fun keepAppearance(intent: Intent?): Boolean {
    val preset = intent?.getStringExtra("colorPreset")
    val scheme = intent?.getStringExtra("scheme")
    if (preset == null && scheme == null) return false
    Appearance.write(this, preset, scheme)
    return true
  }
}
