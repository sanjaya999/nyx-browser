package com.nyx.browser.media

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.media.app.NotificationCompat.MediaStyle
import androidx.media.session.MediaButtonReceiver
import com.nyx.browser.NyxApplication
import com.nyx.browser.R
import com.nyx.browser.ui.MainActivity

class MediaPlaybackService : Service() {

    private lateinit var mediaSession: MediaSessionCompat
    private lateinit var notificationManager: NotificationManager
    private var wakeLock: PowerManager.WakeLock? = null
    private var isForeground = false
    private var noisyReceiverRegistered = false
    private var currentState: MediaState = MediaState()

    private val becomingNoisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
                dispatchControl("pause")
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        createNotificationChannel()

        mediaSession = MediaSessionCompat(this, "NyxMediaSession").apply {
            setCallback(object : MediaSessionCompat.Callback() {
                override fun onPlay() = dispatchControl("play")
                override fun onPause() = dispatchControl("pause")
                override fun onSkipToNext() = dispatchControl("next")
                override fun onSkipToPrevious() = dispatchControl("previous")
                override fun onStop() {
                    dispatchControl("stop")
                    stopPlaybackService()
                }
            })
            isActive = true
        }

        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG).apply {
            setReferenceCounted(false)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent != null) {
            MediaButtonReceiver.handleIntent(mediaSession, intent)
        }

        when (intent?.action) {
            ACTION_UPDATE_STATE -> {
                val state = MediaState(
                    tabId = intent.getStringExtra(EXTRA_TAB_ID).orEmpty(),
                    playing = intent.getBooleanExtra(EXTRA_PLAYING, false),
                    paused = intent.getBooleanExtra(EXTRA_PAUSED, false),
                    hasMedia = intent.getBooleanExtra(EXTRA_HAS_MEDIA, false),
                    title = intent.getStringExtra(EXTRA_TITLE).orEmpty(),
                    artist = intent.getStringExtra(EXTRA_ARTIST).orEmpty(),
                    album = intent.getStringExtra(EXTRA_ALBUM).orEmpty(),
                    duration = intent.getLongExtra(EXTRA_DURATION, 0L),
                    position = intent.getLongExtra(EXTRA_POSITION, 0L)
                )
                applyMediaState(state)
            }
            ACTION_CONTROL_PLAY -> dispatchControl("play")
            ACTION_CONTROL_PAUSE -> dispatchControl("pause")
            ACTION_CONTROL_NEXT -> dispatchControl("next")
            ACTION_CONTROL_PREV -> dispatchControl("previous")
            ACTION_CONTROL_STOP -> {
                dispatchControl("stop")
                stopPlaybackService()
            }
        }

        return START_NOT_STICKY
    }

    private fun applyMediaState(state: MediaState) {
        currentState = state
        if (!state.hasMedia) {
            stopPlaybackService()
            return
        }

        updateSessionMetadata(state)
        updatePlaybackState(state)

        val notification = buildNotification(state)

        if (state.playing) {
            acquireWakeLock()
            registerNoisyReceiver()
            val fgType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            } else {
                0
            }
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgType)
            isForeground = true
        } else {
            releaseWakeLock()
            unregisterNoisyReceiver()
            if (isForeground) {
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
                isForeground = false
            }
            notificationManager.notify(NOTIFICATION_ID, notification)
        }
    }

    private fun updateSessionMetadata(state: MediaState) {
        val metadata = MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, state.title.ifBlank { getString(R.string.app_name) })
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, state.artist)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, state.album)
            .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, state.duration)
            .build()
        mediaSession.setMetadata(metadata)
    }

    private fun updatePlaybackState(state: MediaState) {
        val actions = PlaybackStateCompat.ACTION_PLAY or
            PlaybackStateCompat.ACTION_PAUSE or
            PlaybackStateCompat.ACTION_PLAY_PAUSE or
            PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
            PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or
            PlaybackStateCompat.ACTION_STOP

        val playbackState = if (state.playing) {
            PlaybackStateCompat.STATE_PLAYING
        } else {
            PlaybackStateCompat.STATE_PAUSED
        }

        val builder = PlaybackStateCompat.Builder()
            .setActions(actions)
            .setState(playbackState, state.position, if (state.playing) 1.0f else 0.0f)
        mediaSession.setPlaybackState(builder.build())
    }

    private fun buildNotification(state: MediaState): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(MainActivity.EXTRA_FOCUS_TAB_ID, state.tabId)
        }
        val contentPendingIntent = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val prevIntent = serviceActionIntent(ACTION_CONTROL_PREV, 1)
        val playPauseIntent = serviceActionIntent(
            if (state.playing) ACTION_CONTROL_PAUSE else ACTION_CONTROL_PLAY,
            2
        )
        val nextIntent = serviceActionIntent(ACTION_CONTROL_NEXT, 3)
        val stopIntent = serviceActionIntent(ACTION_CONTROL_STOP, 4)

        val playPauseIcon = if (state.playing) R.drawable.ic_pause else R.drawable.ic_play
        val playPauseLabel = if (state.playing) getString(R.string.media_pause) else getString(R.string.media_play)

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_volume_up)
            .setContentTitle(state.title.ifBlank { getString(R.string.app_name) })
            .setContentText(state.artist.ifBlank { getString(R.string.media_playing_in_background) })
            .setContentIntent(contentPendingIntent)
            .setDeleteIntent(stopIntent)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(state.playing)
            .setOnlyAlertOnce(true)
            .addAction(R.drawable.ic_skip_previous, getString(R.string.media_previous), prevIntent)
            .addAction(playPauseIcon, playPauseLabel, playPauseIntent)
            .addAction(R.drawable.ic_skip_next, getString(R.string.media_next), nextIntent)
            .addAction(R.drawable.ic_stop, getString(R.string.media_stop), stopIntent)
            .setStyle(
                MediaStyle()
                    .setMediaSession(mediaSession.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )
            .build()
    }

    private fun serviceActionIntent(action: String, requestCode: Int): PendingIntent {
        val intent = Intent(this, MediaPlaybackService::class.java).apply {
            this.action = action
        }
        return PendingIntent.getService(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun dispatchControl(command: String) {
        val app = application as? NyxApplication ?: return
        app.tabManager.sendMediaControl(command, currentState.tabId.ifBlank { null })
    }

    private fun stopPlaybackService() {
        releaseWakeLock()
        unregisterNoisyReceiver()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        isForeground = false
        notificationManager.cancel(NOTIFICATION_ID)
        stopSelf()
    }

    private fun acquireWakeLock() {
        val wl = wakeLock ?: return
        if (!wl.isHeld) {
            wl.acquire(MAX_WAKELOCK_MS)
        }
    }

    private fun releaseWakeLock() {
        val wl = wakeLock ?: return
        if (wl.isHeld) {
            wl.release()
        }
    }

    private fun registerNoisyReceiver() {
        if (noisyReceiverRegistered) return
        ContextCompat.registerReceiver(
            this,
            becomingNoisyReceiver,
            IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
        noisyReceiverRegistered = true
    }

    private fun unregisterNoisyReceiver() {
        if (!noisyReceiverRegistered) return
        try {
            unregisterReceiver(becomingNoisyReceiver)
        } catch (_: IllegalArgumentException) {
        }
        noisyReceiverRegistered = false
    }

    private fun createNotificationChannel() {
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.media_channel_name),
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = getString(R.string.media_channel_desc)
            setShowBadge(false)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        notificationManager.createNotificationChannel(channel)
    }

    override fun onDestroy() {
        releaseWakeLock()
        unregisterNoisyReceiver()
        mediaSession.isActive = false
        mediaSession.release()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL_ID = "nyx_media_playback"
        private const val NOTIFICATION_ID = 4201
        private const val WAKE_LOCK_TAG = "NyxBrowser:MediaPlayback"
        private const val MAX_WAKELOCK_MS = 4L * 60L * 60L * 1000L

        const val ACTION_UPDATE_STATE = "com.nyx.browser.media.UPDATE_STATE"
        const val ACTION_CONTROL_PLAY = "com.nyx.browser.media.PLAY"
        const val ACTION_CONTROL_PAUSE = "com.nyx.browser.media.PAUSE"
        const val ACTION_CONTROL_NEXT = "com.nyx.browser.media.NEXT"
        const val ACTION_CONTROL_PREV = "com.nyx.browser.media.PREV"
        const val ACTION_CONTROL_STOP = "com.nyx.browser.media.STOP"

        const val EXTRA_TAB_ID = "extra_tab_id"
        const val EXTRA_PLAYING = "extra_playing"
        const val EXTRA_PAUSED = "extra_paused"
        const val EXTRA_HAS_MEDIA = "extra_has_media"
        const val EXTRA_TITLE = "extra_title"
        const val EXTRA_ARTIST = "extra_artist"
        const val EXTRA_ALBUM = "extra_album"
        const val EXTRA_DURATION = "extra_duration"
        const val EXTRA_POSITION = "extra_position"

        fun updateState(context: Context, state: MediaState) {
            val intent = Intent(context, MediaPlaybackService::class.java).apply {
                action = ACTION_UPDATE_STATE
                putExtra(EXTRA_TAB_ID, state.tabId)
                putExtra(EXTRA_PLAYING, state.playing)
                putExtra(EXTRA_PAUSED, state.paused)
                putExtra(EXTRA_HAS_MEDIA, state.hasMedia)
                putExtra(EXTRA_TITLE, state.title)
                putExtra(EXTRA_ARTIST, state.artist)
                putExtra(EXTRA_ALBUM, state.album)
                putExtra(EXTRA_DURATION, state.duration)
                putExtra(EXTRA_POSITION, state.position)
            }
            if (state.playing) {
                ContextCompat.startForegroundService(context, intent)
            } else {
                try {
                    context.startService(intent)
                } catch (_: IllegalStateException) {
                    // App may be backgrounded and service not running; nothing to update
                }
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, MediaPlaybackService::class.java))
        }
    }
}
