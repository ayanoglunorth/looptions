package com.looptions.practice

import android.Manifest
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.material3.LocalTextStyle
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.appwidget.GlanceAppWidgetManager
import com.looptions.practice.widget.PracticeWidget
import com.looptions.practice.widget.PracticeWidgetReceiver
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.util.Date

// Tokens from DESIGN.md (popup.css :root). Light only, like the extension's pages.
private val Paper = Color(0xFFFCF9FB)
private val Card = Color.White
private val Ink = Color(0xFF2D2134)
private val Muted = Color(0xFF776A82)
private val Line = Color(0xFFECE3EF)
private val Lilac = Color(0xFFA594E3)
private val LilacSoft = Color(0xFFEFE9FB)
private val LilacInk = Color(0xFF5B4A8F)
private val Peach = Color(0xFFF27A36)
private val PeachDeep = Color(0xFFC4501A)
private val PeachSoft = Color(0xFFFDE9DC)
// The extension's type: Outfit for the interface, DM Sans only for the "Loop" + "tions" wordmark (see DESIGN.md).
private val Outfit = FontFamily(Font(R.font.outfit_regular, FontWeight.Normal), Font(R.font.outfit_medium, FontWeight.Medium),
    Font(R.font.outfit_semibold, FontWeight.SemiBold), Font(R.font.outfit_bold, FontWeight.Bold))
private val DmSans = FontFamily(Font(R.font.dmsans_regular, FontWeight.Normal), Font(R.font.dmsans_bold, FontWeight.Bold))
private val PillInk = Color(0xFF4E3F86)

// `field-peach` from pages.css: a 160deg linear with a peach glow top right and a lilac glow bottom left.
private fun Modifier.field() = drawBehind {
    drawRect(Brush.linearGradient(listOf(Color(0xFFF6DCCB), Color(0xFFECE2F7)), start = Offset(size.width * 0.34f, 0f), end = Offset(size.width * 0.66f, size.height)))
    drawRect(Brush.radialGradient(listOf(Color(0xFFF9A26A), Color(0x00F9A26A)), center = Offset(size.width, 0f), radius = size.maxDimension * 0.85f))
    drawRect(Brush.radialGradient(listOf(Color(0xFFC6B6F2), Color(0x00C6B6F2)), center = Offset(0f, size.height), radius = size.maxDimension * 0.7f))
}

private enum class Screen { Home, Practice, Summary, Login, Settings, Words }

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // The app is always light: dark status icons on the paper background.
        val light = SystemBarStyle.light(android.graphics.Color.TRANSPARENT, android.graphics.Color.TRANSPARENT)
        enableEdgeToEdge(statusBarStyle = light, navigationBarStyle = light)
        setContent { Root() }
    }
}

@Composable
private fun Root() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var screen by remember { mutableStateOf(if (Store.pendingAuth != null && !Store.signedIn) Screen.Login else Screen.Home) }
    var rev by remember { mutableIntStateOf(0) } // Store is not observable: bump to redraw after it changed
    var score by remember { mutableStateOf(0 to 0) }
    val askNotifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}

    LaunchedEffect(Unit) {
        if (Build.VERSION.SDK_INT >= 33) askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        if (Store.signedIn) runCatching { Api.sync(ctx); rev++ }
    }

    CompositionLocalProvider(LocalTextStyle provides LocalTextStyle.current.copy(fontFamily = Outfit)) {
    Box(Modifier.fillMaxSize().background(Paper)) {
        when (screen) {
            Screen.Home -> Home(rev, onRefresh = { rev++ }, go = { screen = it })
            Screen.Practice -> PracticeScreen(
                onExit = { screen = Screen.Home; rev++; scope.launch { PracticeWidget.refresh(ctx) } },
                onFinished = { s -> score = s; screen = Screen.Summary },
            )
            Screen.Summary -> Summary(score,
                again = { Store.extraRound = true; Practice.newRound(); screen = Screen.Practice },
                finish = { screen = Screen.Home; rev++; scope.launch { PracticeWidget.refresh(ctx) } })
            Screen.Login -> Login(onDone = { rev++; screen = Screen.Home }, onCancel = { Store.pendingAuth = null; screen = Screen.Home })
            Screen.Settings -> SettingsScreen(rev, onChange = { rev++ }, back = { screen = Screen.Home; rev++ })
            Screen.Words -> WordsScreen(back = { screen = Screen.Home })
        }
    }
    }
}

// ---------- pieces ----------

@Composable
private fun Wordmark() {
    // .wordmark in popup.css: DM Sans, "Loop" 700, "tions" 400, letter-spacing -.03em.
    Row { Text("Loop", style = TextStyle(color = Ink, fontFamily = DmSans, fontSize = 21.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.63).sp))
        Text("tions", style = TextStyle(color = Ink, fontFamily = DmSans, fontSize = 21.sp, fontWeight = FontWeight.Normal, letterSpacing = (-0.63).sp)) }
}

// The Light B logo, as in the popup: 40 px, 25% corners, soft shadow and a hairline.
@Composable
private fun Mark(size: Dp = 40.dp) {
    val shape = RoundedCornerShape(25)
    Image(painterResource(R.drawable.logo_light), null,
        Modifier.size(size).shadow(6.dp, shape, ambientColor = Color(0x335A326E), spotColor = Color(0x335A326E)).clip(shape).border(1.dp, Line, shape),
        contentScale = ContentScale.Crop)
}

@Composable
private fun Pill(text: String, modifier: Modifier = Modifier, primary: Boolean = true, enabled: Boolean = true, onClick: () -> Unit) {
    // .btn-primary in options.css: a 150deg orange gradient with a light corner glow and an orange shadow; .pill is flat lilac.
    val look = if (primary) Modifier.shadow(12.dp, CircleShape, ambientColor = Color(0x66C4501A), spotColor = Color(0xBFC4501A)).clip(CircleShape)
        .background(Brush.linearGradient(listOf(PeachDeep, Color(0xFFA9420F)), start = Offset(0f, 0f), end = Offset(400f, 300f)))
        .drawBehind { drawRect(Brush.radialGradient(listOf(Color(0xFFF7A466), Color(0x00F7A466)), center = Offset(size.width, 0f), radius = size.width * 0.6f)) }
    else Modifier.clip(CircleShape).background(LilacSoft)
    Box(modifier.height(52.dp).then(look).clickable(enabled = enabled, onClick = onClick), contentAlignment = Alignment.Center) {
        Text(text, style = TextStyle(color = if (primary) Color.White else PillInk, fontSize = 16.sp, fontWeight = FontWeight.SemiBold))
    }
}

@Composable
private fun PaperCard(modifier: Modifier = Modifier, onClick: (() -> Unit)? = null, content: @Composable () -> Unit) {
    Box(modifier.shadow(10.dp, RoundedCornerShape(28.dp), ambientColor = Color(0x335A326E), spotColor = Color(0x335A326E)).clip(RoundedCornerShape(28.dp)).background(Card)
        .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).padding(20.dp)) { content() }
}

@Composable
private fun Kicker(text: String) = Text(text.uppercase(), style = TextStyle(color = PeachDeep, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 1.2.sp))

@Composable
private fun Ring(done: Int, goal: Int, streak: Int, size: Dp) {
    Box(Modifier.size(size), contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val w = 12.dp.toPx()
            val inset = w / 2
            val arc = Size(this.size.width - w, this.size.height - w)
            drawArc(Color.White.copy(alpha = 0.7f), 0f, 360f, false, Offset(inset, inset), arc, style = Stroke(w))
            drawArc(PeachDeep, -90f, 360f * (done.coerceAtMost(goal).toFloat() / goal.coerceAtLeast(1)), false, Offset(inset, inset), arc, style = Stroke(w, cap = StrokeCap.Round))
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text("$streak", style = TextStyle(color = PeachDeep, fontSize = 38.sp, fontWeight = FontWeight.Bold))
            Text(stringResource(R.string.streak_label), style = TextStyle(color = Muted, fontSize = 11.sp, fontWeight = FontWeight.Medium))
        }
    }
}

@Composable
private fun TopBar(title: String, back: () -> Unit) {
    // Back on the left, title truly centred: both sides get the same width.
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(72.dp)) {
            Text(stringResource(R.string.back), Modifier.clip(CircleShape).clickable { back() }.padding(horizontal = 12.dp, vertical = 8.dp), style = TextStyle(color = Muted, fontSize = 14.sp, fontWeight = FontWeight.Medium))
        }
        Text(title, Modifier.weight(1f), maxLines = 1, style = TextStyle(color = Ink, fontSize = 18.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center))
        Spacer(Modifier.width(72.dp))
    }
}

// ---------- screens ----------

// Ads are planned for the Home and Settings screens: the slot below keeps its place in the layout, and stays out of the way until this is switched on.
private const val STORE_URL = "https://chromewebstore.google.com/detail/jijepgjadamcdinhnbimmegagddommoe"
private const val ADS_ENABLED = false

@Composable
private fun AdSlot(modifier: Modifier = Modifier) {
    if (!ADS_ENABLED) return
    Box(modifier.fillMaxWidth().height(60.dp).clip(RoundedCornerShape(18.dp)).background(Color.White).border(1.dp, Line, RoundedCornerShape(18.dp)), contentAlignment = Alignment.Center) {
        Text("Ad", style = TextStyle(color = Muted, fontSize = 12.sp))
    }
}

// A tiny drawing of the widget (question + 2 x 2 answers) for the "add the widget" card.
@Composable
private fun WidgetThumb() {
    val shape = RoundedCornerShape(16.dp)
    Column(Modifier.size(width = 96.dp, height = 76.dp).shadow(6.dp, shape, ambientColor = Color(0x225A326E), spotColor = Color(0x225A326E)).clip(shape).background(Paper).border(1.dp, Line, shape).padding(10.dp)) {
        Box(Modifier.size(width = 34.dp, height = 7.dp).clip(CircleShape).background(Ink))
        Spacer(Modifier.height(10.dp))
        repeat(2) { r ->
            Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                repeat(2) { c -> Box(Modifier.weight(1f).height(14.dp).clip(CircleShape).background(if (r == 0 && c == 1) PeachSoft else LilacSoft)) }
            }
            if (r == 0) Spacer(Modifier.height(5.dp))
        }
    }
}

// Small drawing of a browser window with two subtitle lines, for the "Chrome extension" card.
@Composable
private fun BrowserThumb() {
    val shape = RoundedCornerShape(16.dp)
    Column(Modifier.size(width = 96.dp, height = 76.dp).shadow(6.dp, shape, ambientColor = Color(0x225A326E), spotColor = Color(0x225A326E)).clip(shape).background(Paper).border(1.dp, Line, shape)) {
        Row(Modifier.fillMaxWidth().height(18.dp).background(LilacSoft).padding(horizontal = 8.dp), horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.CenterVertically) {
            repeat(3) { Box(Modifier.size(4.dp).clip(CircleShape).background(Muted.copy(alpha = 0.5f))) }
            Spacer(Modifier.width(3.dp))
            Box(Modifier.weight(1f).height(7.dp).clip(CircleShape).background(Paper))
        }
        Column(Modifier.fillMaxSize().padding(horizontal = 10.dp), verticalArrangement = Arrangement.Bottom) {
            Box(Modifier.fillMaxWidth(0.85f).height(7.dp).clip(CircleShape).background(Ink))
            Spacer(Modifier.height(4.dp))
            Box(Modifier.fillMaxWidth(0.6f).height(7.dp).clip(CircleShape).background(PeachDeep))
            Spacer(Modifier.height(8.dp))
        }
    }
}

@Composable
private fun Tag(text: String) {
    Text(text.uppercase(), Modifier.clip(CircleShape).background(LilacSoft).padding(horizontal = 10.dp, vertical = 3.dp),
        style = TextStyle(color = PillInk, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.8.sp))
}

@Composable
private fun Home(rev: Int, onRefresh: () -> Unit, go: (Screen) -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var syncing by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    @Suppress("UNUSED_EXPRESSION") rev
    val words = Store.words.size
    val goal = Store.todayGoal; val done = Store.answeredToday
    val canPin = AppWidgetManager.getInstance(ctx).isRequestPinAppWidgetSupported
    val hasWidget = AppWidgetManager.getInstance(ctx).getAppWidgetIds(android.content.ComponentName(ctx, PracticeWidgetReceiver::class.java)).isNotEmpty()
    var err by remember { mutableStateOf<String?>(null) }
    // Right after sign-in the first sync may not have finished (or failed): run it here and show why if it fails.
    LaunchedEffect(Unit) {
        if (Store.signedIn && Store.lastSyncAt == 0L) {
            syncing = true
            err = runCatching { Api.sync(ctx) }.exceptionOrNull()?.let { it.message ?: it.toString() }
            failed = err != null; syncing = false; onRefresh()
        }
    }

    // The scrolling part takes the height that is left; the ad slot is pinned under it.
    Column(Modifier.fillMaxSize().systemBarsPadding().padding(horizontal = 20.dp)) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(top = 12.dp, bottom = 12.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                    Mark()
                    Spacer(Modifier.width(10.dp))
                    Column {
                        Wordmark()
                        if (words > 0) Text(stringResource(R.string.words_count, words), style = TextStyle(color = Color(0xFF5D4F68), fontSize = 12.5.sp))
                    }
                }
                Text(stringResource(R.string.settings), Modifier.clip(CircleShape).clickable { go(Screen.Settings) }.padding(horizontal = 12.dp, vertical = 8.dp),
                    style = TextStyle(color = Muted, fontSize = 14.sp, fontWeight = FontWeight.Medium))
            }
            Spacer(Modifier.height(16.dp))
            Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(36.dp)).field().padding(24.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Ring(done, goal, Store.streak, 124.dp)
                    Spacer(Modifier.width(20.dp))
                    Column(Modifier.weight(1f)) {
                        Kicker(stringResource(if (Store.goalReached) R.string.goal_done else R.string.today_label))
                        Spacer(Modifier.height(6.dp))
                        Text(stringResource(R.string.today_progress, minOf(done, goal), goal), style = TextStyle(color = Ink, fontSize = 22.sp, fontWeight = FontWeight.Bold))
                        Text(if (Store.streak > 0) stringResource(R.string.streak_days, Store.streak) else stringResource(R.string.streak_none),
                            style = TextStyle(color = Muted, fontSize = 14.sp))
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
            if (words > 0) {
                Pill(stringResource(if (Store.goalReached) R.string.practice_more else R.string.start_practice), Modifier.fillMaxWidth()) {
                    if (Store.goalReached) Store.extraRound = true
                    go(Screen.Practice)
                }
                Spacer(Modifier.height(12.dp))
                // Up next: the words that are due, then a way into the whole list.
                val now = System.currentTimeMillis()
                val next = Store.words.filter { it.optLong("due", 0) <= now }.sortedBy { it.optLong("due", 0) }.take(3)
                PaperCard(Modifier.fillMaxWidth(), onClick = { go(Screen.Words) }) {
                    Column {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(stringResource(R.string.up_next), Modifier.weight(1f), style = TextStyle(color = Ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold))
                            Text(stringResource(R.string.words_open), style = TextStyle(color = PeachDeep, fontSize = 14.sp, fontWeight = FontWeight.SemiBold))
                        }
                        Spacer(Modifier.height(8.dp))
                        if (next.isEmpty()) Text(stringResource(R.string.nothing_due), style = TextStyle(color = Muted, fontSize = 14.sp))
                        next.forEach { w ->
                            Row(Modifier.fillMaxWidth().padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text(w.optString("word"), Modifier.weight(0.45f), maxLines = 1, style = TextStyle(color = Ink, fontSize = 15.sp, fontWeight = FontWeight.SemiBold))
                                Text(w.optString("translation"), Modifier.weight(0.55f), maxLines = 1, style = TextStyle(color = Muted, fontSize = 14.sp, textAlign = TextAlign.End))
                            }
                        }
                        Spacer(Modifier.height(10.dp))
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                when { failed -> stringResource(R.string.sync_failed); syncing -> stringResource(R.string.syncing); else -> stringResource(R.string.last_sync, syncText()) },
                                Modifier.weight(1f), maxLines = 1, style = TextStyle(color = if (failed) PeachDeep else Muted, fontSize = 12.5.sp),
                            )
                            if (Store.signedIn) Text(stringResource(R.string.sync_now), Modifier.clip(CircleShape).clickable(enabled = !syncing) {
                                scope.launch { syncing = true; failed = false; failed = runCatching { Api.sync(ctx) }.isFailure; syncing = false; onRefresh() }
                            }.padding(horizontal = 10.dp, vertical = 6.dp), style = TextStyle(color = PeachDeep, fontSize = 13.sp, fontWeight = FontWeight.SemiBold))
                        }
                    }
                }
            } else {
                PaperCard(Modifier.fillMaxWidth()) {
                    Column {
                        Text(stringResource(R.string.no_words_title), style = TextStyle(color = Ink, fontSize = 18.sp, fontWeight = FontWeight.Bold))
                        Spacer(Modifier.height(6.dp))
                        Text(stringResource(R.string.no_words_body), style = TextStyle(color = Muted, fontSize = 14.sp, lineHeight = 20.sp))
                    }
                }
                if (failed) {
                    Spacer(Modifier.height(8.dp))
                    Text(stringResource(R.string.sync_failed) + (err?.let { " ($it)" } ?: ""), style = TextStyle(color = PeachDeep, fontSize = 13.sp))
                }
                Spacer(Modifier.height(12.dp))
                if (!Store.signedIn) Pill(stringResource(R.string.sign_in_google), Modifier.fillMaxWidth()) { Api.beginAuth(ctx); go(Screen.Login) }
                else Pill(stringResource(R.string.sync_now), Modifier.fillMaxWidth()) {
                    scope.launch { syncing = true; runCatching { Api.sync(ctx) }; syncing = false; onRefresh() }
                }
            }
            if (words > 0) {
                Spacer(Modifier.height(12.dp))
                PaperCard(Modifier.fillMaxWidth()) {
                    Column {
                        Text(stringResource(R.string.this_week), style = TextStyle(color = Ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold))
                        Spacer(Modifier.height(12.dp))
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Store.week().forEachIndexed { i, (date, reached) ->
                                val isToday = i == 6
                                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                    Box(Modifier.size(34.dp).clip(CircleShape).background(if (reached) PeachDeep else LilacSoft).then(if (isToday && !reached) Modifier.border(2.dp, PeachDeep, CircleShape) else Modifier), contentAlignment = Alignment.Center) {
                                        if (reached) Canvas(Modifier.size(14.dp)) {
                                            val w = 2.2.dp.toPx()
                                            drawLine(Color.White, Offset(size.width * 0.05f, size.height * 0.55f), Offset(size.width * 0.38f, size.height * 0.88f), w, StrokeCap.Round)
                                            drawLine(Color.White, Offset(size.width * 0.38f, size.height * 0.88f), Offset(size.width * 0.95f, size.height * 0.12f), w, StrokeCap.Round)
                                        }
                                    }
                                    Spacer(Modifier.height(6.dp))
                                    Text(date.dayOfWeek.getDisplayName(java.time.format.TextStyle.NARROW, java.util.Locale.getDefault()), style = TextStyle(color = if (isToday) PeachDeep else Muted, fontSize = 12.sp, fontWeight = if (isToday) FontWeight.Bold else FontWeight.Medium))
                                }
                            }
                        }
                    }
                }
            }
            if (canPin && !hasWidget) {
                Spacer(Modifier.height(12.dp))
                PaperCard(Modifier.fillMaxWidth()) {
                    Column {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            WidgetThumb()
                            Spacer(Modifier.width(16.dp))
                            Column(Modifier.weight(1f)) {
                                Tag(stringResource(R.string.tag_widget))
                                Spacer(Modifier.height(6.dp))
                                Text(stringResource(R.string.widget_title), style = TextStyle(color = Ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold))
                                Spacer(Modifier.height(2.dp))
                                Text(stringResource(R.string.widget_body), style = TextStyle(color = Muted, fontSize = 13.sp, lineHeight = 18.sp))
                            }
                        }
                        Spacer(Modifier.height(14.dp))
                        Pill(stringResource(R.string.add_widget), Modifier.fillMaxWidth(), primary = false) {
                            scope.launch { GlanceAppWidgetManager(ctx).requestPinGlanceAppWidget(PracticeWidgetReceiver::class.java) }
                        }
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            PaperCard(Modifier.fillMaxWidth()) {
                Column {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        BrowserThumb()
                        Spacer(Modifier.width(16.dp))
                        Column(Modifier.weight(1f)) {
                            Tag(stringResource(R.string.tag_browser))
                            Spacer(Modifier.height(6.dp))
                            Text(stringResource(R.string.chrome_title), style = TextStyle(color = Ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold))
                            Spacer(Modifier.height(2.dp))
                            Text(stringResource(R.string.chrome_body), style = TextStyle(color = Muted, fontSize = 13.sp, lineHeight = 18.sp))
                        }
                    }
                    Spacer(Modifier.height(14.dp))
                    Pill(stringResource(R.string.get_extension), Modifier.fillMaxWidth(), primary = false) {
                        ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(STORE_URL)))
                    }
                }
            }
        }
        AdSlot(Modifier.padding(bottom = 12.dp))
    }
}

private fun syncText(): String =
    if (Store.lastSyncAt == 0L) "—" else DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(Store.lastSyncAt))

@Composable
private fun PracticeScreen(onExit: () -> Unit, onFinished: (Pair<Int, Int>) -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var rev by remember { mutableIntStateOf(0) }
    @Suppress("UNUSED_EXPRESSION") rev
    val card = Practice.current(ctx)
    BackHandler { onExit() }
    if (card == null) { LaunchedEffect(Unit) { onExit() }; return }
    val res = Practice.results()

    Column(Modifier.fillMaxSize().field().systemBarsPadding().padding(horizontal = 20.dp, vertical = 12.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(40.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.7f)).clickable { onExit() }, contentAlignment = Alignment.Center) {
                Canvas(Modifier.size(14.dp)) {
                    val s = Stroke(2.dp.toPx(), cap = StrokeCap.Round)
                    drawLine(Ink, Offset(0f, 0f), Offset(size.width, size.height), s.width, StrokeCap.Round)
                    drawLine(Ink, Offset(size.width, 0f), Offset(0f, size.height), s.width, StrokeCap.Round)
                }
            }
            Spacer(Modifier.width(16.dp))
            // One dot per question: right = orange, wrong = lilac, the current one is ringed.
            Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                res.forEachIndexed { i, r ->
                    val c = when (r) { 1 -> PeachDeep; 0 -> Lilac; else -> Color.White }
                    Box(Modifier.weight(1f).height(if (i == card.index) 10.dp else 6.dp).clip(CircleShape).background(c))
                }
            }
        }
        // The question and answers scroll (long sentences, big system fonts); the Next button stays pinned below.
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(top = 20.dp, bottom = 12.dp)) {
            if (card.free) Text(stringResource(R.string.free_practice), Modifier.padding(start = 4.dp, bottom = 8.dp), style = TextStyle(color = Muted, fontSize = 12.sp, fontWeight = FontWeight.Medium))
            PaperCard(Modifier.fillMaxWidth()) {
                Column {
                    Kicker(stringResource(when (card.q.type) { "choice" -> R.string.q_choice; "reverse" -> R.string.q_reverse; else -> R.string.q_cloze }))
                    Spacer(Modifier.height(10.dp))
                    Text(card.q.prompt, style = TextStyle(color = Ink, fontSize = if (card.q.type == "cloze") 20.sp else 30.sp, fontWeight = FontWeight.Bold, lineHeight = if (card.q.type == "cloze") 28.sp else 36.sp))
                    card.q.hint?.let { Spacer(Modifier.height(8.dp)); Text(it, style = TextStyle(color = PeachDeep, fontSize = 15.sp, fontWeight = FontWeight.Medium)) }
                }
            }
            Spacer(Modifier.height(20.dp))
            card.q.options.forEachIndexed { i, opt ->
                val isAnswer = opt == card.q.answer
                val picked = card.picked == i
                val bg = when { card.answered && isAnswer -> PeachDeep; card.answered && picked -> Lilac; else -> Color.White }
                val fg = when { card.answered && (isAnswer || picked) -> Color.White; card.answered -> Muted; else -> Ink }
                val shape = RoundedCornerShape(28.dp)
                Box(
                    Modifier.fillMaxWidth().heightIn(min = 56.dp).shadow(if (card.answered) 0.dp else 6.dp, shape, ambientColor = Color(0x225A326E), spotColor = Color(0x225A326E))
                        .clip(shape).background(bg).clickable(enabled = !card.answered) {
                            Practice.answer(ctx, i); rev++
                            scope.launch { PracticeWidget.refresh(ctx) }
                        }.padding(horizontal = 24.dp, vertical = 12.dp),
                    contentAlignment = Alignment.CenterStart,
                ) { Text(opt, maxLines = 3, style = TextStyle(color = fg, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, lineHeight = 22.sp)) }
                Spacer(Modifier.height(10.dp))
            }
            if (card.answered) {
                Text(if (card.correct) stringResource(R.string.correct) else stringResource(R.string.answer_was, card.q.answer),
                    Modifier.padding(start = 4.dp, top = 4.dp), style = TextStyle(color = if (card.correct) PeachDeep else LilacInk, fontSize = 16.sp, fontWeight = FontWeight.Bold))
            }
        }
        if (card.answered) {
            Pill(stringResource(R.string.next), Modifier.fillMaxWidth()) {
                val last = card.index == card.total - 1
                if (last) { val r = Practice.results(); Practice.next(); onFinished(r.count { it == 1 } to r.size) }
                else { Practice.next(); rev++ }
                scope.launch { PracticeWidget.refresh(ctx) }
            }
        } else Spacer(Modifier.height(52.dp))
    }
}

@Composable
private fun Summary(score: Pair<Int, Int>, again: () -> Unit, finish: () -> Unit) {
    BackHandler { finish() }
    Column(Modifier.fillMaxSize().field().systemBarsPadding().padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Text("${score.first}", style = TextStyle(color = PeachDeep, fontSize = 96.sp, fontWeight = FontWeight.Bold))
        Text(stringResource(R.string.round_score, score.first, score.second), style = TextStyle(color = Ink, fontSize = 20.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center))
        Spacer(Modifier.height(6.dp))
        Text(if (Store.streak > 0) stringResource(R.string.streak_days, Store.streak) else stringResource(R.string.round_done), style = TextStyle(color = Muted, fontSize = 15.sp))
        Spacer(Modifier.height(36.dp))
        Pill(stringResource(R.string.another_round), Modifier.fillMaxWidth(), onClick = again)
        Spacer(Modifier.height(10.dp))
        Pill(stringResource(R.string.finish), primary = false, modifier = Modifier.fillMaxWidth(), onClick = finish)
    }
}

@Composable
private fun Login(onDone: () -> Unit, onCancel: () -> Unit) {
    val ctx = LocalContext.current
    var attempt by remember { mutableStateOf(Api.pendingAttempt()) }
    var expired by remember { mutableStateOf(attempt == null) }
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    BackHandler { onCancel() }
    LaunchedEffect(Unit) { while (true) { delay(1000); now = System.currentTimeMillis() } }
    LaunchedEffect(attempt) {
        val a = attempt ?: return@LaunchedEffect
        while (true) {
            delay(2000)
            val over = System.currentTimeMillis() - a.at > Api.TTL_MS
            val r = runCatching { Api.poll(a) }.getOrNull()
            if (r == Api.Poll.Done) { onDone(); return@LaunchedEffect }
            // A 404 before the code is confirmed just means "not yet": only give up once the code's time is up.
            if (over) { expired = true; Store.pendingAuth = null; return@LaunchedEffect }
        }
    }
    Column(Modifier.fillMaxSize().systemBarsPadding().padding(24.dp), verticalArrangement = Arrangement.Center) {
        Kicker(stringResource(R.string.login_title))
        Spacer(Modifier.height(12.dp))
        val shown = attempt
        if (shown != null && !expired) {
            val left = ((shown.at + Api.TTL_MS - now) / 1000).coerceAtLeast(0)
            // Centered card: the code is what people come back to read, so it gets the whole middle of the screen.
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(28.dp)).background(PeachSoft).padding(vertical = 28.dp, horizontal = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Kicker(stringResource(R.string.login_code_label))
                Spacer(Modifier.height(10.dp))
                Text(shown.code.toCharArray().joinToString(" "), style = TextStyle(color = PeachDeep, fontSize = 72.sp, fontWeight = FontWeight.Bold, letterSpacing = 4.sp))
                Spacer(Modifier.height(10.dp))
                Text(stringResource(R.string.login_left, "%d:%02d".format(left / 60, left % 60)), style = TextStyle(color = if (left <= 30) PeachDeep else Muted, fontSize = 14.sp, fontWeight = FontWeight.SemiBold))
            }
            Spacer(Modifier.height(16.dp))
            Text(stringResource(R.string.login_step1), style = TextStyle(color = Ink, fontSize = 16.sp, lineHeight = 23.sp, textAlign = TextAlign.Center), modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(6.dp))
            Text(stringResource(R.string.login_hint), style = TextStyle(color = Muted, fontSize = 14.sp, lineHeight = 20.sp, textAlign = TextAlign.Center), modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(24.dp))
            Pill(stringResource(R.string.login_open), Modifier.fillMaxWidth()) { Api.openAuthPage(ctx, shown) }
            Spacer(Modifier.height(16.dp))
            Text(stringResource(R.string.login_waiting), style = TextStyle(color = Muted, fontSize = 14.sp, textAlign = TextAlign.Center), modifier = Modifier.fillMaxWidth())
        } else {
            Text(stringResource(R.string.login_expired), style = TextStyle(color = Ink, fontSize = 16.sp))
            Spacer(Modifier.height(20.dp))
            Pill(stringResource(R.string.sign_in_google), Modifier.fillMaxWidth()) { attempt = Api.beginAuth(ctx); expired = false }
        }
        Spacer(Modifier.height(12.dp))
        Pill(stringResource(R.string.back), primary = false, modifier = Modifier.fillMaxWidth(), onClick = onCancel)
    }
}

@Composable
private fun SettingsScreen(rev: Int, onChange: () -> Unit, back: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    @Suppress("UNUSED_EXPRESSION") rev
    BackHandler { back() }
    @OptIn(ExperimentalLayoutApi::class)
    @Composable fun Chips(values: List<Int>, selected: Int, label: (Int) -> String, pick: (Int) -> Unit) {
        // Wraps to a second line instead of squeezing the last chip (five hours do not fit one row on a narrow phone).
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            values.forEach { v ->
                val on = v == selected
                Box(Modifier.clip(CircleShape).background(if (on) PeachDeep else LilacSoft).clickable { pick(v) }.padding(horizontal = 16.dp, vertical = 10.dp)) {
                    Text(label(v), maxLines = 1, style = TextStyle(color = if (on) Color.White else LilacInk, fontSize = 15.sp, fontWeight = FontWeight.SemiBold))
                }
            }
        }
    }
    Column(Modifier.fillMaxSize().systemBarsPadding().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 12.dp)) {
        TopBar(stringResource(R.string.settings), back)
        Spacer(Modifier.height(20.dp))
        PaperCard(Modifier.fillMaxWidth()) {
            Column {
                Text(stringResource(R.string.setting_goal), style = TextStyle(color = Ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold))
                Text(stringResource(R.string.setting_goal_hint), style = TextStyle(color = Muted, fontSize = 13.sp))
                Spacer(Modifier.height(12.dp))
                Chips(listOf(5, 10, 15, 20), Store.goal, { "$it" }) { Store.goal = it; Practice.newRound(); onChange(); scope.launch { PracticeWidget.refresh(ctx) } }
            }
        }
        Spacer(Modifier.height(12.dp))
        PaperCard(Modifier.fillMaxWidth()) {
            Column {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).padding(end = 12.dp)) {
                        Text(stringResource(R.string.setting_reminder), style = TextStyle(color = Ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold))
                        Text(stringResource(R.string.setting_reminder_hint), style = TextStyle(color = Muted, fontSize = 13.sp))
                    }
                    Box(Modifier.size(52.dp, 30.dp).clip(CircleShape).background(if (Store.reminderOn) PeachDeep else Color(0xFF8F829B))
                        .clickable { Store.reminderOn = !Store.reminderOn; Reminders.scheduleReminder(ctx); onChange() }.padding(3.dp),
                        contentAlignment = if (Store.reminderOn) Alignment.CenterEnd else Alignment.CenterStart) {
                        Box(Modifier.size(24.dp).clip(CircleShape).background(Color.White))
                    }
                }
                if (Store.reminderOn) {
                    Spacer(Modifier.height(12.dp))
                    Chips(listOf(8, 12, 18, 20, 22), Store.reminderHour, { "%02d:00".format(it) }) { Store.reminderHour = it; Reminders.scheduleReminder(ctx); onChange() }
                }
            }
        }
        Spacer(Modifier.height(12.dp))
        PaperCard(Modifier.fillMaxWidth()) {
            Column {
                Text(stringResource(R.string.account), style = TextStyle(color = Ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold))
                Text(Store.email ?: "—", maxLines = 1, style = TextStyle(color = Muted, fontSize = 14.sp))
                if (Store.signedIn) {
                    Spacer(Modifier.height(12.dp))
                    Pill(stringResource(R.string.sign_out), primary = false, modifier = Modifier.fillMaxWidth()) {
                        scope.launch { Api.signOut(); PracticeWidget.refresh(ctx); back() }
                    }
                }
            }
        }
        AdSlot(Modifier.padding(top = 12.dp))
        Spacer(Modifier.height(20.dp))
        val version = remember { runCatching { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName }.getOrNull() ?: "" }
        Text(stringResource(R.string.app_version, version), Modifier.fillMaxWidth(), style = TextStyle(color = Muted, fontSize = 12.sp, textAlign = TextAlign.Center))
    }
}

@Composable
private fun WordsScreen(back: () -> Unit) {
    BackHandler { back() }
    var query by remember { mutableStateOf("") }
    val now = System.currentTimeMillis()
    val all = remember { Store.words.sortedByDescending { it.optLong("at", 0) } }
    val list = remember(query) { if (query.isBlank()) all else all.filter { it.optString("word").contains(query, true) || it.optString("translation").contains(query, true) } }
    Column(Modifier.fillMaxSize().systemBarsPadding().padding(horizontal = 20.dp, vertical = 12.dp)) {
        TopBar(stringResource(R.string.words_title), back)
        Spacer(Modifier.height(16.dp))
        Box(Modifier.fillMaxWidth().clip(CircleShape).background(LilacSoft).padding(horizontal = 20.dp, vertical = 14.dp)) {
            if (query.isEmpty()) Text(stringResource(R.string.words_search), style = TextStyle(color = Muted, fontSize = 16.sp))
            BasicTextField(query, { query = it }, singleLine = true, textStyle = TextStyle(color = Ink, fontSize = 16.sp, fontFamily = Outfit), cursorBrush = SolidColor(PeachDeep), modifier = Modifier.fillMaxWidth())
        }
        Spacer(Modifier.height(12.dp))
        if (list.isEmpty()) Text(stringResource(R.string.words_none), Modifier.fillMaxWidth().padding(top = 32.dp), style = TextStyle(color = Muted, fontSize = 15.sp, textAlign = TextAlign.Center))
        LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(10.dp), contentPadding = androidx.compose.foundation.layout.PaddingValues(bottom = 16.dp)) {
            items(list, key = { Review.key(it) }) { w ->
                val box = w.optInt("box", 0).coerceIn(0, 4)
                val due = w.optLong("due", 0) <= now
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(Card).border(1.dp, Line, RoundedCornerShape(22.dp)).padding(horizontal = 18.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(w.optString("word"), maxLines = 1, style = TextStyle(color = Ink, fontSize = 17.sp, fontWeight = FontWeight.SemiBold))
                        val tr = w.optString("translation")
                        if (tr.isNotEmpty()) Text(tr, maxLines = 2, style = TextStyle(color = Muted, fontSize = 14.sp, lineHeight = 19.sp))
                    }
                    Spacer(Modifier.width(12.dp))
                    Column(horizontalAlignment = Alignment.End) {
                        // Four steps of the Leitner box: filled = how far the word has climbed.
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { repeat(4) { Box(Modifier.size(8.dp).clip(CircleShape).background(if (it < box) PeachDeep else LilacSoft)) } }
                        if (due) { Spacer(Modifier.height(6.dp)); Text(stringResource(R.string.word_due), style = TextStyle(color = PeachDeep, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)) }
                    }
                }
            }
        }
    }
}
