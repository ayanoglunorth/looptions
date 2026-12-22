package com.looptions.practice

import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.regex.Pattern
import kotlin.random.Random

// Port of src/core/review.js and src/core/sync.js. Words stay JSONObjects so fields the extension adds later survive a round trip.
// A word is {word, translation, from, to, context, at, box?, due?, rv?}; no box = box 1, no due = due now.
object Review {
    const val DAY = 86_400_000L
    private val WAIT_DAYS = longArrayOf(1, 3, 7, 21) // by the box the word is in afterwards

    class Question(val type: String, val prompt: String, val options: List<String>, val answer: String, val hint: String?) {
        fun toJson() = JSONObject().put("type", type).put("prompt", prompt).put("options", JSONArray(options))
            .put("answer", answer).put("hint", hint ?: "")
        companion object {
            fun from(o: JSONObject) = Question(
                o.getString("type"), o.getString("prompt"),
                o.getJSONArray("options").let { a -> List(a.length()) { a.getString(it) } },
                o.getString("answer"), o.optString("hint").ifEmpty { null },
            )
        }
    }

    fun key(w: JSONObject) = "${w.optString("word").trim().lowercase(Locale.ROOT)}|${w.optString("from")}|${w.optString("to")}"

    fun dueWords(words: List<JSONObject>, now: Long, n: Int) =
        words.filter { it.optLong("due", 0) <= now }.sortedBy { it.optLong("due", 0) }.take(n)

    // Right: one box up (max 4), next review after that box's wait. Wrong: back to box 1, tomorrow.
    fun grade(w: JSONObject, correct: Boolean, now: Long): JSONObject {
        val cur = w.optInt("box", 0).takeIf { it > 0 } ?: 1
        val box = if (correct) minOf(4, cur + 1) else 1
        val wait = WAIT_DAYS[if (correct) box - 1 else 0]
        return JSONObject(w.toString()).put("box", box).put("rv", now).put("due", now + wait * DAY)
    }

    // The saved sentence with the word blanked; null when the word is not in it.
    fun blankContext(w: JSONObject): String? {
        val ctx = w.optString("context"); val word = w.optString("word")
        if (ctx.isEmpty() || word.isEmpty()) return null
        val re = Pattern.compile("(?<!\\p{L})${Pattern.quote(word)}(?!\\p{L})", Pattern.CASE_INSENSITIVE or Pattern.UNICODE_CASE)
        val m = re.matcher(ctx)
        return if (m.find()) ctx.replaceRange(m.start(), m.end(), "____") else null
    }

    private fun pickOthers(pool: Collection<String>, n: Int, rnd: Random) = pool.toSet().shuffled(rnd).take(n)

    // One multiple-choice question, or null when there is not enough to choose from. English words get CEFR fillers when the notebook is small.
    fun makeQuestion(w: JSONObject, all: List<JSONObject>, rnd: Random, fillers: List<String>): Question? {
        val word = w.optString("word"); val tr = w.optString("translation")
        val others = all.filter { it !== w && it.optString("from") == w.optString("from") && it.optString("to") == w.optString("to") }
        val saved = pickOthers(others.map { it.optString("word") }.filter { !it.equals(word, true) }, 3, rnd)
        val words = if (saved.size >= 3 || w.optString("from") != "en") saved
        else saved + pickOthers(fillers.filter { !it.equals(word, true) && it !in saved }, 3 - saved.size, rnd)
        val trs = pickOthers(others.map { it.optString("translation") }.filter { it.isNotEmpty() && it != tr }, 3, rnd)
        val blank = blankContext(w)
        fun pick(type: String, prompt: String, right: String, wrong: List<String>, hint: String? = null) =
            Question(type, prompt, (listOf(right) + wrong).shuffled(rnd), right, hint)
        val makers = buildList<() -> Question> {
            if (trs.size == 3) add { pick("choice", word, tr, trs) }
            if (words.size == 3) add { pick("reverse", tr, word, words) }
            if (blank != null && words.size == 3) add { pick("cloze", blank, word, words, tr) }
        }
        return makers.takeIf { it.isNotEmpty() }?.get(rnd.nextInt(makers.size))?.invoke()
    }

    class Item(val key: String, val free: Boolean, val q: Question)

    // The due words with their questions; with nothing due, a random free-practice pick that leaves the schedule alone.
    fun makeSession(words: List<JSONObject>, now: Long, rnd: Random, fillers: List<String>, n: Int): List<Item> {
        fun build(ws: List<JSONObject>, free: Boolean) = ws.mapNotNull { w -> makeQuestion(w, words, rnd, fillers)?.let { Item(key(w), free, it) } }
        val due = build(dueWords(words, now, n), false)
        return due.ifEmpty { build(words.shuffled(rnd).take(n), true) }
    }

    // ---- cloud merge (sync.js) ----

    // Union of both lists without losing local or remote entries or practice progress, honouring deletion tombstones.
    fun mergeWords(local: List<JSONObject>, remote: List<JSONObject>, deleted: JSONObject): List<JSONObject> {
        val map = LinkedHashMap<String, JSONObject>()
        fun put(w: JSONObject, prefer: Boolean) {
            if (w.optString("word").isEmpty()) return
            val k = key(w)
            if (deleted.optLong(k, 0) >= w.optLong("at", 0)) return
            val prev = map[k] ?: run { map[k] = JSONObject(w.toString()); return }
            val rvA = prev.optLong("rv", 0); val rvB = w.optLong("rv", 0)
            val boxA = prev.optInt("box", 0); val boxB = w.optInt("box", 0)
            val dueA = prev.optLong("due", 0); val dueB = w.optLong("due", 0)
            // The newer review wins, so a wrong answer (box back to 1) is not undone by an older copy with a higher box.
            val pickNew = if (rvA != rvB) rvB > rvA
            else boxB > boxA || (boxB == boxA && (dueB > dueA || (dueB == dueA && (prefer || w.optLong("at", 0) > prev.optLong("at", 0)))))
            val base = JSONObject((if (pickNew) w else prev).toString())
            val other = if (pickNew) prev else w
            base.put("context", base.optString("context").ifEmpty { other.optString("context") })
            base.put("translation", base.optString("translation").ifEmpty { other.optString("translation") })
            // A refreshed meaning (higher tv) wins whichever copy was reviewed last.
            if (other.optInt("tv", 0) > base.optInt("tv", 0) && other.optString("translation").isNotEmpty()) {
                base.put("translation", other.optString("translation")).put("tv", other.optInt("tv")).put("was", other.optString("was"))
            }
            base.put("at", maxOf(prev.optLong("at", 0), w.optLong("at", 0)))
            map[k] = base
        }
        remote.forEach { put(it, false) }
        local.forEach { put(it, true) }
        return map.values.sortedByDescending { it.optLong("at", 0) }
    }

    // Tombstones ({key: deletedAtMs}) from both sides, minus words re-added later, capped at maxEntries newest.
    fun mergeDeleted(a: JSONObject, b: JSONObject, live: List<JSONObject>, maxEntries: Int = 5000): JSONObject {
        val out = HashMap<String, Long>()
        for (src in listOf(b, a)) for (k in src.keys()) { val ts = src.optLong(k, 0); if (k.isNotEmpty() && ts > (out[k] ?: 0)) out[k] = ts }
        for (w in live) { val k = key(w); if ((out[k] ?: 0) > 0 && w.optLong("at", 0) > out[k]!!) out.remove(k) }
        val kept = if (out.size <= maxEntries) out.entries else out.entries.sortedByDescending { it.value }.take(maxEntries)
        return JSONObject().also { o -> kept.forEach { o.put(it.key, it.value) } }
    }

    // Four digits shown next to the sign-in button; same formula as DS.authCode and the worker's authCode.
    fun authCode(state: String) = (state.take(8).toLong(16) % 10000).toString().padStart(4, '0')
}
