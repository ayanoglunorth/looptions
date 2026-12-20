package com.looptions.practice

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

// Mirrors test/review.test.js and test/sync.test.js: the phone must make the same decisions as the extension, or the two fight over a word.
class ReviewTest {
    private fun w(word: String, tr: String, vararg extra: Pair<String, Any>) =
        JSONObject().put("word", word).put("translation", tr).put("from", "en").put("to", "tr").also { o -> extra.forEach { o.put(it.first, it.second) } }

    private val day = Review.DAY

    @Test fun rightAnswerMovesUpOneBoxAndWaitsThatBoxsDays() {
        val g = Review.grade(w("apple", "elma"), true, 1000)
        assertEquals(2, g.getInt("box")); assertEquals(1000 + 3 * day, g.getLong("due")); assertEquals(1000L, g.getLong("rv"))
    }

    @Test fun wrongAnswerFallsToBoxOneAndTomorrow() {
        val g = Review.grade(w("apple", "elma", "box" to 4), false, 5000)
        assertEquals(1, g.getInt("box")); assertEquals(5000 + day, g.getLong("due"))
    }

    @Test fun boxNeverPassesFour() = assertEquals(4, Review.grade(w("a", "b", "box" to 4), true, 0).getInt("box"))

    @Test fun dueWordsAreLongestOverdueFirst() {
        val due = Review.dueWords(listOf(w("c", "x", "due" to 300L), w("a", "x", "due" to 100L), w("b", "x", "due" to 99999L)), 500, 15)
        assertEquals(listOf("a", "c"), due.map { it.getString("word") })
    }

    @Test fun newerReviewWinsEvenWithLowerBox() {
        val local = listOf(w("apple", "elma", "box" to 1, "rv" to 200L, "at" to 1L))
        val remote = listOf(w("apple", "elma", "box" to 3, "rv" to 100L, "at" to 1L))
        assertEquals(1, Review.mergeWords(local, remote, JSONObject()).single().getInt("box"))
    }

    @Test fun deletedWordStaysGoneUnlessReaddedLater() {
        val del = JSONObject().put(Review.key(w("apple", "elma")), 500L)
        assertTrue(Review.mergeWords(listOf(w("apple", "elma", "at" to 400L)), emptyList(), del).isEmpty())
        assertEquals(1, Review.mergeWords(listOf(w("apple", "elma", "at" to 600L)), emptyList(), del).size)
    }

    @Test fun authCodeMatchesTheWorkersFormula() {
        // parseInt('0000270f', 16) = 9999 -> '9999'; parseInt('00000001', 16) = 1 -> '0001'
        assertEquals("9999", Review.authCode("0000270f" + "0".repeat(56)))
        assertEquals("0001", Review.authCode("00000001" + "0".repeat(56)))
    }

    @Test fun clozeBlanksTheWholeWordOnly() {
        assertEquals("I ate an ____ today", Review.blankContext(w("apple", "elma", "context" to "I ate an apple today")))
        assertNull(Review.blankContext(w("app", "x", "context" to "I ate an apple today")))
    }

    @Test fun smallNotebookGetsEnglishFillersAndAlwaysOffersTheRightAnswer() {
        val me = w("apple", "elma")
        val q = Review.makeQuestion(me, listOf(me), Random(1), listOf("table", "chair", "river", "stone"))
        assertNotNull(q)
        if (q!!.type == "reverse") { assertEquals(4, q.options.size); assertTrue(q.answer in q.options) }
    }
}
