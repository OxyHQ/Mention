// Mention's native host (Bloom ADR 0004, N-P2): the app's root is Bloom's Compose runtime drawing
// `MentionNative`'s `App` (its NavigationStack and screens, compiled from `.bloom`). No React
// Native, no Hermes, no JavaScript engine.
package org.mention.app.native_

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import bloom.mention.mentionnative.MentionApp
import so.oxy.bloom.ui.BloomThemeProvider

class MainActivity : ComponentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    BenchNetwork.install(this)
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    setContent { BloomThemeProvider { MentionApp() } }
  }
}
