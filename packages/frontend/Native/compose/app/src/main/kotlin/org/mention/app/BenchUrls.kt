// A bench build's link opener (main's ruling, 12-02): a link a bench run taps must never open a
// browser on the test phone, which is the owner's. In an APK whose id ends in `.bench`, opening an
// http(s) link logs `BLOOM_BENCH_URL=<url>` (tag BLOOM_BENCH) and starts nothing; the run resolves
// the URL itself without launching anything. Every other link (`mention://`, `mailto:`) and every
// other build (the app, `.dev`) open as before.
package org.mention.app

import android.content.Context
import android.util.Log
import androidx.compose.ui.platform.UriHandler

object BenchUrls {
  /** Whether this APK is a bench build (`org.mention.app.bench`). */
  fun isBench(context: Context): Boolean = context.packageName.endsWith(".bench")

  /**
   * The app's opener: `base` itself, or in a bench build, `base` for everything but http(s) links,
   * which are logged instead.
   */
  fun handler(base: UriHandler, bench: Boolean): UriHandler {
    if (!bench) return base
    return object : UriHandler {
      override fun openUri(uri: String) {
        val web = uri.startsWith("https://", ignoreCase = true) || uri.startsWith("http://", ignoreCase = true)
        if (web) {
          Log.i("BLOOM_BENCH", "BLOOM_BENCH_URL=$uri")
          return
        }
        base.openUri(uri)
      }
    }
  }
}
