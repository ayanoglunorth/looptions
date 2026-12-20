package com.looptions.practice

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.looptions.practice.widget.PracticeWidget
import java.time.Duration
import java.time.LocalDateTime
import java.util.concurrent.TimeUnit

// Background jobs: pull words saved on the desktop, push practice progress, the evening reminder, and the widget's day rollover.
object Reminders {
    private const val CHANNEL = "daily"
    private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    fun scheduleAll(ctx: Context) {
        val wm = WorkManager.getInstance(ctx)
        wm.enqueueUniquePeriodicWork("pull", ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<SyncWorker>(6, TimeUnit.HOURS).setConstraints(online).build())
        scheduleReminder(ctx)
    }

    // Debounced: a burst of answers becomes one upload shortly after the last one.
    fun pushSoon(ctx: Context) {
        if (!Store.signedIn) return
        WorkManager.getInstance(ctx).enqueueUniqueWork("push", ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<SyncWorker>().setInitialDelay(20, TimeUnit.SECONDS).setConstraints(online).build())
    }

    // One-shot at the next reminder hour; the worker schedules the following day, so the time can change without a drifting period.
    fun scheduleReminder(ctx: Context) {
        val wm = WorkManager.getInstance(ctx)
        if (!Store.reminderOn) { wm.cancelUniqueWork("reminder"); return }
        val now = LocalDateTime.now()
        var at = now.toLocalDate().atTime(Store.reminderHour, 0)
        if (!at.isAfter(now)) at = at.plusDays(1)
        wm.enqueueUniqueWork("reminder", ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<ReminderWorker>().setInitialDelay(Duration.between(now, at)).build())
    }

    fun notify(ctx: Context) {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, ctx.getString(R.string.notif_channel), NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(ctx, 0, Intent(ctx, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val streak = Store.streak
        val n = NotificationCompat.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_notify)
            .setContentTitle(ctx.getString(R.string.notif_title))
            .setContentText(if (streak > 0) ctx.getString(R.string.notif_body_streak, streak) else ctx.getString(R.string.notif_body))
            .setContentIntent(open).setAutoCancel(true).build()
        NotificationManagerCompat.from(ctx).notify(1, n)
    }
}

class SyncWorker(ctx: Context, p: WorkerParameters) : CoroutineWorker(ctx, p) {
    override suspend fun doWork(): Result {
        if (!Store.signedIn) return Result.success()
        return try { Api.sync(applicationContext); Result.success() } catch (e: Exception) { Result.retry() }
    }
}

class ReminderWorker(ctx: Context, p: WorkerParameters) : CoroutineWorker(ctx, p) {
    override suspend fun doWork(): Result {
        // Only nag when there is something to practise and today's goal is still open.
        if (Store.words.isNotEmpty() && !Store.goalReached) Reminders.notify(applicationContext)
        Reminders.scheduleReminder(applicationContext)
        PracticeWidget.refresh(applicationContext)
        return Result.success()
    }
}
