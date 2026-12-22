package com.looptions.practice

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate

// Everything the app keeps, in one private SharedPreferences file. The widget runs in the same process, so it reads the same state.
// prefs and vocab belong to the extension: they are held exactly as the server sent them and sent back unchanged.
object Store {
    private lateinit var sp: SharedPreferences

    fun init(c: Context) { if (!::sp.isInitialized) sp = c.applicationContext.getSharedPreferences("looptions", Context.MODE_PRIVATE) }

    private fun obj(k: String) = runCatching { JSONObject(sp.getString(k, null) ?: "{}") }.getOrDefault(JSONObject())

    var words: List<JSONObject>
        get() = runCatching { JSONArray(sp.getString("words", null) ?: "[]").let { a -> List(a.length()) { a.getJSONObject(it) } } }.getOrDefault(emptyList())
        set(v) = sp.edit().putString("words", JSONArray(v).toString()).apply()

    var deleted: JSONObject
        get() = obj("deleted")
        set(v) = sp.edit().putString("deleted", v.toString()).apply()
    var vocab: JSONObject
        get() = obj("vocab")
        set(v) = sp.edit().putString("vocab", v.toString()).apply()
    var prefs: JSONObject
        get() = obj("prefs")
        set(v) = sp.edit().putString("prefs", v.toString()).apply()

    // Sign-in: the session token the worker issued, and the updatedAt of the last cloud version this device merged.
    var token: String?
        get() = sp.getString("token", null)
        set(v) = sp.edit().putString("token", v).apply()
    var email: String?
        get() = sp.getString("email", null)
        set(v) = sp.edit().putString("email", v).apply()
    var syncedAt: Long
        get() = sp.getLong("syncedAt", 0)
        set(v) = sp.edit().putLong("syncedAt", v).apply()
    var lastSyncAt: Long
        get() = sp.getLong("lastSyncAt", 0)
        set(v) = sp.edit().putLong("lastSyncAt", v).apply()
    val signedIn get() = token != null

    // A sign-in that was started and not finished: survives the app being killed while the browser is open.
    var pendingAuth: JSONObject?
        get() = sp.getString("pendingAuth", null)?.let { runCatching { JSONObject(it) }.getOrNull() }
        set(v) = sp.edit().apply { if (v == null) remove("pendingAuth") else putString("pendingAuth", v.toString()) }.apply()

    // Round in progress: {items:[{k,free,q}], i, picked, res:[-1|0|1]}.
    var session: JSONObject?
        get() = sp.getString("session", null)?.let { runCatching { JSONObject(it) }.getOrNull() }
        set(v) = sp.edit().apply { if (v == null) remove("session") else putString("session", v.toString()) }.apply()

    var widgetFlip: Boolean
        get() = sp.getBoolean("widgetFlip", false)
        set(v) = sp.edit().putBoolean("widgetFlip", v).apply()

    var goal: Int
        get() = sp.getInt("goal", 10)
        set(v) = sp.edit().putInt("goal", v).apply()
    var reminderOn: Boolean
        get() = sp.getBoolean("reminderOn", true)
        set(v) = sp.edit().putBoolean("reminderOn", v).apply()
    var reminderHour: Int
        get() = sp.getInt("reminderHour", 20)
        set(v) = sp.edit().putInt("reminderHour", v).apply()

    // Days on which the goal was reached ("yyyy-MM-dd"), and how many questions were answered today.
    private var days: Set<String>
        get() = runCatching { JSONArray(sp.getString("days", null) ?: "[]").let { a -> (0 until a.length()).map { a.getString(it) }.toSet() } }.getOrDefault(emptySet())
        set(v) = sp.edit().putString("days", JSONArray(v.sorted().takeLast(400)).toString()).apply()

    private fun today() = LocalDate.now().toString()
    val answeredToday: Int get() = if (sp.getString("countDay", null) == today()) sp.getInt("count", 0) else 0

    // The goal is never larger than the notebook, so a small word list can still finish its day.
    val todayGoal: Int get() = minOf(goal, maxOf(1, words.size))
    val goalReached: Boolean get() = today() in days

    // The last seven days ending today, oldest first, each with whether that day's goal was reached.
    fun week(): List<Pair<LocalDate, Boolean>> = LocalDate.now().let { t -> (6 downTo 0).map { t.minusDays(it.toLong()) }.map { it to (it.toString() in days) } }

    // "One more round" after the goal: keeps the done screen away for the rest of the day.
    var extraRound: Boolean
        get() = sp.getString("extraDay", null) == today()
        set(v) = sp.edit().apply { if (v) putString("extraDay", today()) else remove("extraDay") }.apply()

    fun countAnswer() {
        val n = answeredToday + 1
        sp.edit().putString("countDay", today()).putInt("count", n).apply()
        if (n >= todayGoal) days = days + today()
    }

    // Consecutive goal days ending today, or yesterday while today is still open.
    val streak: Int get() {
        val d = days
        var day = LocalDate.now()
        if (day.toString() !in d) day = day.minusDays(1)
        var n = 0
        while (day.toString() in d) { n++; day = day.minusDays(1) }
        return n
    }

    fun clearAccount() {
        sp.edit().remove("token").remove("email").remove("syncedAt").remove("lastSyncAt").remove("pendingAuth").remove("session")
            .remove("words").remove("deleted").remove("vocab").remove("prefs").apply()
    }
}
