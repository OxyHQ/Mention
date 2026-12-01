// The bench build's network (React Native's `feedBench.ts`, on the native host): the screens' reads
// answered from the fixture in the APK's assets (`fixture/feed/<n>.json`, `fixture/post/<id>.json`),
// every other request refused. Logs `BLOOM_BENCH feed-page <n>` the first time a page is served and
// `BLOOM_BENCH net-blocked <host>` once per refused host, as React Native's bench does. A build
// without `fixture/` installs nothing.
package org.mention.app.native_

import android.content.Context
import android.util.Log
import java.io.IOException
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import so.oxy.bloom.std.BloomHttp
import so.oxy.bloom.std.HTTPReply

object BenchNetwork {
  private const val HOST = "fixture.mention.invalid"
  private val served = ConcurrentHashMap.newKeySet<String>()
  private val refused = ConcurrentHashMap.newKeySet<String>()

  /** Installs the bench's network when the APK carries the fixture; whether it did. */
  fun install(context: Context): Boolean {
    val assets = context.applicationContext.assets
    if (assets.list("fixture").isNullOrEmpty()) return false
    BloomHttp.intercept = { method, url, _ ->
      val uri = URI(url)
      if (method != "GET" || uri.host != HOST) {
        val host = uri.host ?: url.take(40)
        if (refused.add(host)) Log.i("BLOOM_BENCH", "BLOOM_BENCH net-blocked $host")
        throw IOException("bench: no network ($host)")
      }
      val path = uri.path.trimStart('/')
      val text = try {
        assets.open("fixture/$path").use { it.readBytes().toString(Charsets.UTF_8) }
      } catch (e: IOException) {
        null
      }
      if (text != null && path.startsWith("feed/") && served.add(path)) {
        val n = path.removePrefix("feed/").removeSuffix(".json").toIntOrNull()
        if (n != null) Log.i("BLOOM_BENCH", "BLOOM_BENCH feed-page ${n + 1}")
      }
      if (text == null) HTTPReply(404L, "", emptyMap()) else HTTPReply(200L, text, mapOf("content-type" to "application/json"))
    }
    return true
  }
}
