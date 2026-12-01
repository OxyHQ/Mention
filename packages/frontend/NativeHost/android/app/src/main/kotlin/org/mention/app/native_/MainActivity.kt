// Mention's native host (Bloom ADR 0004, N-P2): the app's root is Bloom's Compose runtime drawing
// `MentionNative`'s `App` (its NavigationStack and screens, compiled from `.bloom`). No React
// Native, no Hermes, no JavaScript engine.
package org.mention.app.native_

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.CompositionLocalProvider
import bloom.mention.mentionnative.FeedMode
import bloom.mention.mentionnative.MentionApp
import bloom.mention.mentionnative.feedMode
import so.oxy.bloom.ui.BloomThemeProvider

class MainActivity : ComponentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // A bench build (the fixture in its assets) reads the fixture and nothing else; any other build
    // reads Mention's API.
    val mode = if (BenchNetwork.install(this)) FeedMode.fixture else FeedMode.api
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    setContent {
      CompositionLocalProvider(feedMode.local provides mode) { BloomThemeProvider { MentionApp() } }
    }
  }
}
