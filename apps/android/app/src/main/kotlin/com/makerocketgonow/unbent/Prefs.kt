package com.makerocketgonow.unbent

import android.content.Context
import androidx.core.content.edit
import com.makerocketgonow.unbent.api.SessionCookie

/**
 * The two things this app remembers: which Unbent it talks to, and the session cookie that
 * proves who it is.
 *
 * Plain `SharedPreferences` in the app's private data directory, deliberately, matching the
 * CLI's reasoning in packages/migrate/src/token-store.ts. What is stored is a revocable
 * 30-day session, not a password: on a non-rooted device the file is unreadable by other
 * apps, and `allowBackup="false"` keeps it off Google's servers. EncryptedSharedPreferences
 * would add a Keystore round trip and a deprecated dependency to protect against an
 * attacker who, having root, could read the key material too.
 *
 * The session is stored per-origin. Pointing the app at a different instance must not send
 * the old instance's credential to it, the same trap the CLI's per-origin credentials file
 * avoids.
 */
class Prefs(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    /** Origin of the instance, normalized, never with a trailing slash. */
    var instance: String
        get() = prefs.getString(KEY_INSTANCE, null) ?: BuildConfig.DEFAULT_INSTANCE
        set(value) = prefs.edit { putString(KEY_INSTANCE, normalizeOrigin(value)) }

    /**
     * The session cookie for the current instance, or null when this phone is not signed in.
     *
     * The cookie rather than a bare token: see [SessionCookie]. Name and value are stored
     * separately because the name is part of what was learned from the server, not
     * something to guess again when the cookie is put back into a WebView.
     *
     * Written only through [keepSession] and [clearSession], so no sign-in can store a
     * cookie without passing the age block.
     */
    var session: SessionCookie?
        get() {
            val name = prefs.getString(sessionKey("name", instance), null) ?: return null
            val value = prefs.getString(sessionKey("value", instance), null) ?: return null
            return SessionCookie(name, value)
        }
        private set(value) = prefs.edit {
            // Whoever [account] named, a session set or cleared may be someone else's.
            remove(sessionKey("account", instance))
            if (value == null) {
                remove(sessionKey("name", instance))
                remove(sessionKey("value", instance))
            } else {
                putString(sessionKey("name", instance), value.name)
                putString(sessionKey("value", instance), value.value)
            }
        }

    /**
     * The id of the account the session belongs to, once something has asked the server
     * (`/api/me`); null until then, and again whenever the session changes.
     *
     * The app works from the session alone and never needed this. A capture kept for
     * weeks does: it is sent only as the account it was shared from, and choosing which
     * kept capture to send must not take a request per capture (`CaptureWork`). Written
     * by whoever learns it, never guessed, and per instance like the session.
     */
    var account: String?
        get() = prefs.getString(sessionKey("account", instance), null)
        set(value) = prefs.edit {
            if (value == null) remove(sessionKey("account", instance)) else putString(sessionKey("account", instance), value)
        }

    val isSignedIn: Boolean get() = session != null

    /**
     * Where the last capture was filed, offered first by the next one.
     *
     * A share sheet is used in runs (five receipts in a row go to the same place) and
     * the notebook picked last time is the likeliest answer. Per origin like the session,
     * since a notebook name belongs to one instance's account.
     */
    var lastNotebook: String?
        get() = prefs.getString("lastNotebook:${normalizeOrigin(instance)}", null)
        set(value) = prefs.edit {
            val key = "lastNotebook:${normalizeOrigin(instance)}"
            if (value == null) remove(key) else putString(key, value)
        }

    /**
     * Google Play said the person on this phone is under the app's minimum age, and the app
     * keeps them out until Play says otherwise (`AgeGate`). For the phone, not per instance
     * like everything else here: an age belongs to the person, not to an account, and
     * pointing the app at another address must not be a way round it.
     */
    var ageBlocked: Boolean
        get() = prefs.getBoolean(KEY_AGE_BLOCKED, false)
        set(value) = prefs.edit { putBoolean(KEY_AGE_BLOCKED, value) }

    /**
     * A session was stored and Play has not yet answered for it.
     *
     * Sign-in writes the cookie and finishes at once, so its own age check dies with it.
     * The share sheet asks again on that change, on its own `lifecycleScope`. Closing the
     * sheet (Cancel, Back, the system killing it) cancels that ask too, and a later share
     * made while already signed in does not ask Play at all. This flag is how that later
     * share still knows the check never finished. Cleared once Play has answered, or when
     * a Minor verdict records a block. For the phone, like [ageBlocked], not per instance.
     */
    var ageCheckPending: Boolean
        get() = prefs.getBoolean(KEY_AGE_CHECK_PENDING, false)
        set(value) = prefs.edit { putBoolean(KEY_AGE_CHECK_PENDING, value) }

    /**
     * Stores the session a sign-in just brought, unless an age block has been recorded,
     * and says whether it did.
     *
     * Play's answer can land while a Google sheet or a code check is still in flight. The
     * block then signs the phone out and puts `AgeBlockedActivity` up; writing the cookie
     * afterwards would leave the account reachable from the share sheet behind that screen.
     * The iOS app refuses the same way in `RootViewController`'s sign-in callback. Here
     * rather than beside the gate so the rule sits on the one way in to [session].
     */
    fun keepSession(session: SessionCookie): Boolean {
        if (ageBlocked) return false
        this.session = session
        return true
    }

    fun clearSession() {
        session = null
    }

    private fun sessionKey(part: String, origin: String) = "session.$part:${normalizeOrigin(origin)}"

    companion object {
        private const val NAME = "unbent"
        private const val KEY_INSTANCE = "instance"
        private const val KEY_AGE_BLOCKED = "ageBlocked"
        private const val KEY_AGE_CHECK_PENDING = "ageCheckPending"

        /**
         * Trims a typed address to a bare origin.
         *
         * Users type "unbent.app", "https://unbent.app/", sometimes with a path from a
         * copied link. Everything downstream concatenates "/api/…", so a trailing slash or
         * a stray path produces a URL that 404s in a way that looks like a server fault.
         */
        fun normalizeOrigin(raw: String): String {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) return trimmed
            val withScheme = if (trimmed.contains("://")) trimmed else "https://$trimmed"
            return try {
                val url = java.net.URI(withScheme)
                val port = if (url.port == -1) "" else ":${url.port}"
                "${url.scheme}://${url.host}$port"
            } catch (_: Exception) {
                withScheme.trimEnd('/')
            }
        }
    }
}
