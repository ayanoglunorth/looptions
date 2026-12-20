package com.looptions.practice

import android.content.Context
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import com.looptions.practice.widget.PracticeWidget
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom

// The same Cloudflare Worker the extension talks to (see LOOKUP_URL in src/background.js): Google sign-in with a 4-digit code, and /sync.
object Api {
    private const val BASE = "https://looptions-lookup.nadasmobile.workers.dev"

    class HttpError(val status: Int, message: String) : Exception(message)

    private suspend fun call(path: String, method: String, body: JSONObject? = null, token: String? = null): Pair<Int, JSONObject> =
        withContext(Dispatchers.IO) {
            val c = (URL(BASE + path).openConnection() as HttpURLConnection).apply {
                requestMethod = method; connectTimeout = 15_000; readTimeout = 30_000
                setRequestProperty("Accept", "application/json")
                if (token != null) setRequestProperty("Authorization", "Bearer $token")
                if (body != null) { doOutput = true; setRequestProperty("Content-Type", "application/json") }
            }
            try {
                if (body != null) c.outputStream.use { it.write(body.toString().toByteArray()) }
                val code = c.responseCode
                val text = (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: "{}"
                val json = runCatching { JSONObject(text) }.getOrDefault(JSONObject())
                if (code >= 400) throw HttpError(code, json.optString("error", "HTTP $code"))
                code to json
            } finally { c.disconnect() }
        }

    // ---- sign-in ----

    // `at` is when the code was issued; the sign-in is given up TTL_MS after it (the worker keeps no row until the code is confirmed, so its 404 cannot tell).
    class Attempt(val verifier: String, val state: String, val code: String, val at: Long)
    const val TTL_MS = 5 * 60_000L

    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

    fun beginAuth(ctx: Context): Attempt {
        val verifier = hex(ByteArray(32).also { SecureRandom().nextBytes(it) })
        val state = hex(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))
        val a = Attempt(verifier, state, Review.authCode(state), System.currentTimeMillis())
        Store.pendingAuth = JSONObject().put("verifier", verifier).put("state", state).put("at", a.at)
        openAuthPage(ctx, a)
        return a
    }

    fun openAuthPage(ctx: Context, a: Attempt) {
        val intent = CustomTabsIntent.Builder().build()
        intent.intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        intent.launchUrl(ctx, Uri.parse("$BASE/auth/google?state=${a.state}"))
    }

    fun pendingAttempt(): Attempt? = Store.pendingAuth?.let { Attempt(it.getString("verifier"), it.getString("state"), Review.authCode(it.getString("state")), it.optLong("at", System.currentTimeMillis())) }

    enum class Poll { Pending, Done, Expired }

    // One poll of the worker. Done means the token was handed over, kept, and the first sync ran.
    suspend fun poll(a: Attempt): Poll {
        val (code, json) = try { call("/auth/poll?state=${a.state}&verifier=${a.verifier}", "GET") }
        catch (e: HttpError) { if (e.status == 404) return Poll.Expired else throw e }
        if (code == 202 || json.optBoolean("pending")) return Poll.Pending
        val token = json.optString("token"); val email = json.optString("email")
        if (token.isEmpty()) return Poll.Expired
        // The server hands the token over once: keep it before the first sync, so a failed sync can be retried.
        Store.token = token; Store.email = email; Store.syncedAt = 0; Store.pendingAuth = null
        // A failed first sync must not turn a finished sign-in into "expired": the home screen retries it.
        runCatching { sync() }
        return Poll.Done
    }

    suspend fun signOut() {
        Store.token?.let { t -> runCatching { call("/auth/logout", "POST", JSONObject(), t) } }
        Store.clearAccount()
    }

    // ---- sync (initialMergeSync in background.js) ----

    suspend fun sync(ctx: Context? = null) {
        val token = Store.token ?: return
        for (attempt in 0..1) {
            val remote = try { call("/sync", "GET", token = token).second }
            catch (e: HttpError) { if (e.status == 401) { Store.token = null; Store.email = null }; throw e }
            val remoteWords = remote.optJSONArray("words")?.let { a -> List(a.length()) { a.getJSONObject(it) } } ?: emptyList()
            val remoteVocab = remote.optJSONObject("vocab") ?: JSONObject()
            val remoteDel = remote.optJSONObject("deletedWords") ?: JSONObject()
            val del = Review.mergeDeleted(Store.deleted, remoteDel, emptyList())
            val words = Review.mergeWords(Store.words, remoteWords, del)
            val deleted = Review.mergeDeleted(del, JSONObject(), words)
            Store.words = words; Store.deleted = deleted; Store.vocab = remoteVocab
            remote.optJSONObject("prefs")?.let { Store.prefs = it }
            val vocabOut = JSONObject(remoteVocab.toString()).also { if (deleted.length() > 0) it.put("__deleted", deleted) }
            val payload = JSONObject().put("words", org.json.JSONArray(words)).put("vocab", vocabOut).put("deletedWords", deleted)
                .put("prefs", Store.prefs).put("baseUpdatedAt", remote.optLong("updatedAt", 0))
            try {
                val pushed = call("/sync", "POST", payload, token).second
                Store.syncedAt = pushed.optLong("updatedAt", System.currentTimeMillis())
                Store.lastSyncAt = System.currentTimeMillis()
                ctx?.let { PracticeWidget.refresh(it) }
                return
            } catch (e: HttpError) {
                if (e.status == 409 && attempt == 0) continue
                throw e
            }
        }
    }
}
