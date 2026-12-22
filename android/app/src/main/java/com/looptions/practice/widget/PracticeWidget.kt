package com.looptions.practice.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalSize
import androidx.glance.action.Action
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.GlanceRemoteViews
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import com.looptions.practice.MainActivity
import com.looptions.practice.Practice
import com.looptions.practice.R
import com.looptions.practice.Store

// Same tokens as DESIGN.md. The widget is always paper-coloured, like the extension's cards, so the app and widget read as one product.
private val Paper = ColorProvider(Color(0xFFFCF9FB))
private val Ink = ColorProvider(Color(0xFF2D2134))
private val Muted = ColorProvider(Color(0xFF776A82))
private val PeachDeep = ColorProvider(Color(0xFFC4501A))
private val PeachSoft = ColorProvider(Color(0xFFFDE9DC))
private val LilacSoft = ColorProvider(Color(0xFFEFE9FB))
private val LilacInk = ColorProvider(Color(0xFF5B4A8F))
private val White = ColorProvider(Color.White)

private val OptionIndex = ActionParameters.Key<Int>("option")

class PracticeWidget : GlanceAppWidget() {
    // One design that scales: the widget can't be resized below 4x2 cells (see practice_widget_info.xml), so the answer grid is always 2 x 2.
    override val sizeMode = SizeMode.Exact

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent { GlanceTheme { PracticeContent(context) } }
    }

    companion object {
        // Re-renders every placed widget right now. Glance's own update() goes through a background session that Samsung's app freezer
        // can leave stale after a tap, so the views are composed here and pushed to the launcher before the callback returns.
        @OptIn(androidx.glance.appwidget.ExperimentalGlanceRemoteViewsApi::class)
        suspend fun refresh(context: Context) {
            val glance = GlanceAppWidgetManager(context)
            val manager = AppWidgetManager.getInstance(context)
            glance.getGlanceIds(PracticeWidget::class.java).forEach { gid ->
                val id = glance.getAppWidgetId(gid)
                val o = manager.getAppWidgetOptions(id)
                val size = DpSize(o.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 250).dp, o.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 200).dp)
                val views = GlanceRemoteViews().compose(context, size = size) { GlanceTheme { PracticeContent(context) } }
                // The launcher reuses the old views when the new ones share their layout, and then drops the first answer button
                // after a result card. Alternating between two identical roots makes it build the widget from scratch every time.
                Store.widgetFlip = !Store.widgetFlip
                val root = RemoteViews(context.packageName, if (Store.widgetFlip) R.layout.widget_root_a else R.layout.widget_root_b)
                root.removeAllViews(android.R.id.background)
                root.addView(android.R.id.background, views.remoteViews)
                manager.updateAppWidget(id, root)
            }
        }
    }
}

@Composable
private fun PracticeContent(context: Context) {
    val size = LocalSize.current
    val tall = size.height >= 240.dp
    val open = actionStartActivity(Intent(context, MainActivity::class.java))
    val words = Store.words
    val goal = Store.todayGoal
    val done = Store.answeredToday
    val streak = Store.streak
    val card = if (words.isEmpty()) null else Practice.current(context)

    Column(GlanceModifier.fillMaxSize().background(Paper).cornerRadius(24.dp).padding(14.dp)) {
        // Header: the popup's Light B mark and "Loop" + "tions" wordmark (system font: a widget cannot load Outfit/DM Sans), progress on the right.
        Row(GlanceModifier.fillMaxWidth().height(24.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
            Image(ImageProvider(R.drawable.logo_light), null, GlanceModifier.size(22.dp).cornerRadius(6.dp))
            Spacer(GlanceModifier.width(8.dp))
            Text("Loop", style = TextStyle(color = Ink, fontSize = 14.sp, fontWeight = FontWeight.Bold))
            Text("tions", style = TextStyle(color = Ink, fontSize = 14.sp, fontWeight = FontWeight.Normal))
            Spacer(GlanceModifier.defaultWeight())
            if (words.isNotEmpty()) {
                Text(
                    (if (streak > 0) context.getString(R.string.streak_days, streak) + " · " else "") + context.getString(R.string.today_progress, minOf(done, goal), goal),
                    maxLines = 1, style = TextStyle(color = Muted, fontSize = 11.sp, fontWeight = FontWeight.Medium),
                )
            }
        }
        Spacer(GlanceModifier.height(8.dp))
        Box(GlanceModifier.fillMaxWidth().defaultWeight()) {
            when {
                words.isEmpty() || card == null -> Message(context.getString(R.string.w_no_words), null, open)
                Store.goalReached && !Store.extraRound && !card.answered ->
                    Done(context, words[(java.time.LocalDate.now().toEpochDay() % words.size).toInt()], tall)
                card.answered -> Result(context, card, tall)
                else -> Question(context, card, tall)
            }
        }
    }
}

@Composable
private fun Message(title: String, button: String?, action: Action) {
    Column(GlanceModifier.fillMaxSize().clickable(action), verticalAlignment = Alignment.CenterVertically, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(title, style = TextStyle(color = Ink, fontSize = 16.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center))
        if (button != null) {
            Spacer(GlanceModifier.height(10.dp))
            Pill(button, GlanceModifier.height(40.dp), action)
        }
    }
}

// Goal reached: a dictionary-style "word of the day" (one saved word, the same all day) and a button to keep practising.
@Composable
private fun Done(context: Context, word: org.json.JSONObject, tall: Boolean) {
    Column(GlanceModifier.fillMaxSize()) {
        Column(GlanceModifier.fillMaxWidth().defaultWeight()) {
            Box(GlanceModifier.background(LilacSoft).cornerRadius(10.dp).padding(horizontal = 10.dp, vertical = 3.dp)) {
                Text(context.getString(R.string.w_word_of_day), maxLines = 1, style = TextStyle(color = LilacInk, fontSize = 12.sp, fontWeight = FontWeight.Bold))
            }
            Spacer(GlanceModifier.height(8.dp))
            Text(word.optString("word"), maxLines = 1, style = TextStyle(color = Ink, fontSize = if (tall) 32.sp else 28.sp, fontWeight = FontWeight.Bold))
            Spacer(GlanceModifier.height(4.dp))
            Text(word.optString("translation"), maxLines = 2, style = TextStyle(color = Ink, fontSize = if (tall) 18.sp else 16.sp, fontWeight = FontWeight.Medium))
        }
        // Secondary on purpose: the word is the point of this screen, practising again is optional.
        Box(GlanceModifier.fillMaxWidth().height(36.dp).background(LilacSoft).cornerRadius(18.dp).clickable(actionRunCallback<MoreAction>()), contentAlignment = Alignment.Center) {
            Text(context.getString(R.string.w_done_more), maxLines = 1, style = TextStyle(color = LilacInk, fontSize = 13.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center))
        }
    }
}

@Composable
private fun Question(context: Context, card: Practice.Card, tall: Boolean) {
    val label = context.getString(when (card.q.type) { "choice" -> R.string.q_choice; "reverse" -> R.string.q_reverse; else -> R.string.q_cloze })
    val cloze = card.q.type == "cloze"
    val h = if (tall) 56.dp else 44.dp
    Column(GlanceModifier.fillMaxSize()) {
        // The prompt gets whatever the answers leave; a sentence (cloze) gets two lines.
        Column(GlanceModifier.fillMaxWidth().defaultWeight()) {
            Text(label, maxLines = 1, style = TextStyle(color = Muted, fontSize = 11.sp, fontWeight = FontWeight.Medium))
            Spacer(GlanceModifier.height(2.dp))
            Text(card.q.prompt, maxLines = if (cloze) 2 else 1, style = TextStyle(color = Ink, fontSize = if (cloze) 14.sp else if (tall) 24.sp else 20.sp, fontWeight = FontWeight.Bold))
        }
        for (row in 0..1) {
            if (row == 1) Spacer(GlanceModifier.height(6.dp))
            Row(GlanceModifier.fillMaxWidth()) {
                for (col in 0..1) {
                    val i = row * 2 + col
                    if (col == 1) Spacer(GlanceModifier.width(6.dp))
                    Option(card.q.options.getOrNull(i) ?: "", i, h, GlanceModifier.defaultWeight())
                }
            }
        }
    }
}

@Composable
private fun Option(text: String, index: Int, height: Dp, modifier: GlanceModifier) {
    Box(
        modifier.height(height).background(LilacSoft).cornerRadius(16.dp).padding(horizontal = 8.dp)
            .clickable(actionRunCallback<AnswerAction>(actionParametersOf(OptionIndex to index))),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, maxLines = 2, style = TextStyle(color = LilacInk, fontSize = 12.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center))
    }
}

@Composable
private fun Result(context: Context, card: Practice.Card, tall: Boolean) {
    val ok = card.correct
    val cloze = card.q.type == "cloze"
    Column(GlanceModifier.fillMaxSize()) {
        // Verdict tag first, then the word, then what it means: top to bottom, nothing wedged between the prompt and its answer.
        Column(GlanceModifier.fillMaxWidth().defaultWeight()) {
            Box(GlanceModifier.background(if (ok) PeachSoft else LilacSoft).cornerRadius(10.dp).padding(horizontal = 10.dp, vertical = 3.dp)) {
                Text(
                    if (ok) context.getString(R.string.correct) else context.getString(R.string.wrong), maxLines = 1,
                    style = TextStyle(color = if (ok) PeachDeep else LilacInk, fontSize = 12.sp, fontWeight = FontWeight.Bold),
                )
            }
            Spacer(GlanceModifier.height(8.dp))
            Text(card.q.prompt, maxLines = if (cloze) 2 else 1, style = TextStyle(color = Ink, fontSize = if (cloze) 14.sp else if (tall) 24.sp else 20.sp, fontWeight = FontWeight.Bold))
            Spacer(GlanceModifier.height(2.dp))
            Text(card.q.answer, maxLines = 2, style = TextStyle(color = Muted, fontSize = 14.sp, fontWeight = FontWeight.Medium))
        }
        Pill(context.getString(R.string.next), GlanceModifier.fillMaxWidth().height(44.dp), actionRunCallback<NextAction>())
    }
}

// A filled peach pill (the extension's primary button). Drawn as a Box so its height is exactly what we set; Glance's Button adds its own minimum.
@Composable
private fun Pill(text: String, modifier: GlanceModifier, action: Action) {
    Box(modifier.background(PeachDeep).cornerRadius(22.dp).padding(horizontal = 20.dp).clickable(action), contentAlignment = Alignment.Center) {
        Text(text, maxLines = 1, style = TextStyle(color = White, fontSize = 15.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center))
    }
}

class AnswerAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        parameters[OptionIndex]?.let { Practice.answer(context, it) }
        PracticeWidget.refresh(context)
    }
}

class NextAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        Practice.next()
        PracticeWidget.refresh(context)
    }
}

// After the day's goal: start another round on purpose.
class MoreAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        Practice.newRound()
        Store.extraRound = true
        PracticeWidget.refresh(context)
    }
}

class PracticeWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = PracticeWidget()
}
