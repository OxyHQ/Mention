// Mention on Android (Bloom ADR 0004, N-P2): the app's root is Bloom's Compose runtime drawing the
// app's `MentionApp` (its NavigationStack and screens, compiled from `.bloom`). No React Native,
// no Hermes, no JavaScript engine.
package org.mention.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.toArgb
import bloom.mention.mentionnative.FeedMode
import bloom.mention.mentionnative.MentionApp
import bloom.mention.mentionnative.copyText
import bloom.mention.mentionnative.feedMode
import bloom.mention.mentionnative.logoAction
import bloom.mention.mentionnative.shareLink
import so.oxy.bloom.ui.AppGlyphs
import so.oxy.bloom.ui.BloomPresets
import so.oxy.bloom.ui.BloomThemeProvider
import so.oxy.bloom.ui.Navigation

class MainActivity : ComponentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // A bench build (the fixture in its assets) reads the fixture and nothing else; any other build
    // reads Mention's API.
    val mode = if (BenchNetwork.install(this)) FeedMode.fixture else FeedMode.api
    AppGlyphs.register("mentionLogo", MentionLogo)
    // The app's string catalogs (`String(localized:)`), bundled in the APK's assets (Bloom #1421).
    so.oxy.bloom.std.registerBundledCatalogs(assets)
    // Oxy's file IDs as images (React Native's ImageResolverProvider, oxy's getFileDownloadUrl):
    // Avatar asks the "thumb" variant, Image the full size.
    so.oxy.bloom.ui.registerImageResolver { id, variant ->
      if (variant == null) "https://cloud.oxy.so/$id" else "https://cloud.oxy.so/$id?variant=$variant"
    }
    keepAppearance(intent)
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // A mention.org link (or `mention://`) that started the app opens its screen as the app starts.
    if (savedInstanceState == null) intent?.data?.let { Navigation.open(it) }
    setContent {
      val look = Appearance.read(this)
      val dark = look.dark ?: isSystemInDarkTheme()
      val palette = BloomPresets.palette(look.preset, dark)
      // Mention's page is its panel's surface (`card`): the shell's page and the status bar's band
      // are that fill, and every lens samples it. A sheet keeps the theme's background, as Bloom's
      // sheets draw on it.
      val page = palette?.card?.let { mapOf("page" to (it.toArgb().toLong() and 0xFFFFFFFFL)) }
      BloomThemeProvider(preset = look.preset, dark = dark, colors = page) {
        CompositionLocalProvider(
          feedMode.local provides mode,
          // React Native's `MentionNavigationLogo`: the action tone in an explicit dark mode.
          logoAction.local provides (look.dark == true),
          // React Native's `Clipboard.setStringAsync`: the post menu's "Copy link".
          copyText.local provides { text: String -> copy(text) },
          // React Native's `Share.share`: a profile's Share opens Android's chooser (Bloom's `shareUrl`).
          shareLink.local provides { url: String -> so.oxy.bloom.ui.shareUrl(so.oxy.bloom.ui.ShareUrlInput(url = url), this) },
        ) { MentionApp() }
      }
    }
  }

  private fun copy(text: String) {
    val clipboard = getSystemService(android.content.ClipboardManager::class.java) ?: return
    clipboard.setPrimaryClip(android.content.ClipData.newPlainText("Mention", text))
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    // A link while the app runs: its screen over the one in front.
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
