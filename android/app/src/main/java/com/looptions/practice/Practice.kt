package com.looptions.practice

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import kotlin.random.Random

// The practice round shared by the app and the widget. The round lives in Store.session, so both always show the same card:
// answer on the widget, open the app, and the same question is already marked.
object Practice {
    class Card(val index: Int, val total: Int, val free: Boolean, val q: Review.Question, val picked: Int) {
        val answered get() = picked >= 0
        val correct get() = answered && q.options[picked] == q.answer
    }

    // How far the round got, for the app's progress dots and summary: -1 open, 0 wrong, 1 right.
    fun results(): List<Int> = Store.session?.optJSONArray("res")?.let { a -> List(a.length()) { a.getInt(it) } } ?: emptyList()

    private var fillers: List<String>? = null
    private fun fillers(ctx: Context) = fillers ?: runCatching {
        ctx.assets.open("fillers_en.txt").bufferedReader().readLines()
    }.getOrDefault(emptyList()).also { fillers = it }

    private fun build(ctx: Context): JSONObject? {
        val items = Review.makeSession(Store.words, System.currentTimeMillis(), Random.Default, fillers(ctx), Store.goal)
        if (items.isEmpty()) return null
        return JSONObject()
            .put("items", JSONArray(items.map { JSONObject().put("k", it.key).put("free", it.free).put("q", it.q.toJson()) }))
            .put("i", 0).put("picked", -1).put("res", JSONArray(List(items.size) { -1 }))
    }

    // The card to show now. Starts a fresh round when there is none or the last one is finished; null when nothing can be asked.
    fun current(ctx: Context): Card? {
        var s = Store.session
        if (s == null || s.getInt("i") >= s.getJSONArray("items").length()) {
            s = build(ctx)
            Store.session = s
        }
        s ?: return null
        val items = s.getJSONArray("items"); val i = s.getInt("i")
        val it = items.getJSONObject(i)
        return Card(i, items.length(), it.getBoolean("free"), Review.Question.from(it.getJSONObject("q")), s.getInt("picked"))
    }

    // True once every card of the round has been answered and moved past.
    fun roundFinished(): Boolean = Store.session?.let { it.getInt("i") >= it.getJSONArray("items").length() } ?: false

    fun answer(ctx: Context, option: Int) {
        val s = Store.session ?: return
        if (s.getInt("picked") >= 0) return
        val i = s.getInt("i"); val item = s.getJSONArray("items").getJSONObject(i)
        val q = Review.Question.from(item.getJSONObject("q"))
        val right = q.options.getOrNull(option) == q.answer
        s.put("picked", option).getJSONArray("res").put(i, if (right) 1 else 0)
        Store.session = s
        if (!item.getBoolean("free")) {
            val words = Store.words.toMutableList()
            val at = words.indexOfFirst { Review.key(it) == item.getString("k") }
            if (at >= 0) { words[at] = Review.grade(words[at], right, System.currentTimeMillis()); Store.words = words }
        }
        Store.countAnswer()
        Reminders.pushSoon(ctx)
    }

    fun next() {
        val s = Store.session ?: return
        s.put("i", s.getInt("i") + 1).put("picked", -1)
        Store.session = s
    }

    // Drops a finished round so the next current() builds a new one from whatever is due now.
    fun newRound() { Store.session = null }
}
