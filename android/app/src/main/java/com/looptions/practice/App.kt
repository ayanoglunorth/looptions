package com.looptions.practice

import android.app.Application

class App : Application() {
    override fun onCreate() {
        super.onCreate()
        Store.init(this)
        Reminders.scheduleAll(this)
    }
}
