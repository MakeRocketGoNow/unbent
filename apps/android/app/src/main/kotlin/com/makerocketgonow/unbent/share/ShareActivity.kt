package com.makerocketgonow.unbent.share

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.annotation.VisibleForTesting
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.lifecycle.lifecycleScope
import androidx.work.Data
import com.makerocketgonow.unbent.Prefs
import com.makerocketgonow.unbent.R
import com.makerocketgonow.unbent.api.UnbentApi
import com.makerocketgonow.unbent.ui.AgeGate
import com.makerocketgonow.unbent.ui.CaptureSheet
import com.makerocketgonow.unbent.ui.SignInActivity
import com.makerocketgonow.unbent.ui.checkAgeInBackground
import com.makerocketgonow.unbent.ui.stopIfAgeBlocked
import com.makerocketgonow.unbent.ui.theme.UnbentTheme
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID
import kotlin.concurrent.thread

/**
 * The share-sheet entry point: a sheet over the sending app, then a background upload.
 *
 * The shared bytes are copied into the app's cache the moment this starts, before the
 * sheet has even drawn, because the URI permissions granted with a share are tied to this
 * activity and die with it. Everything after that (naming, filing, and the upload itself)
 * depends on nothing but that copy, so the sending app can go away, and a person who
 * has to sign in first can leave and come back.
 *
 * Save enqueues the upload and leaves. The sheet never waits for bytes to travel: a phone
 * radio is slow, and the notification says when the note has landed.
 */
class ShareActivity : ComponentActivity() {

    private val jobId = UUID.randomUUID().toString()

    /** The files, once copied. Null until then, which is what keeps Save disabled. */
    private var staged by mutableStateOf<List<StagedFile>?>(null)
    /**
     * Why there is nothing to save, when the copy came to nothing. Null until staging
     * has finished, and stays null when something landed (files, or shared text).
     */
    private var problem by mutableStateOf<String?>(null)
    private var title by mutableStateOf("")
    private var signedIn by mutableStateOf(false)
    private var text = ""

    /** The ask after a sign-in this sheet opened, while it may still be out (see [onResume]). */
    private var recheck: Job? = null
    private var waitingToSave = false

    /** Handed to the upload worker, which clears the copied files once it is done with them. */
    private var enqueued = false

    /** Closed without saving; the staging thread reads it, in case it finishes after. */
    @Volatile private var discarded = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        val uris = extractUris(intent)
        text = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
        val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)

        if (uris.isEmpty() && text.isEmpty()) {
            Toast.makeText(this, R.string.nothing_to_share, Toast.LENGTH_SHORT).show()
            finish()
            return
        }
        // The iOS share extension refuses here too. A block already cleared the session,
        // so the sheet would otherwise offer to keep the files for a sign-in the app will
        // not allow, and Save would enqueue an upload the worker might still send if a
        // late sign-in wrote a cookie behind the blocked screen.
        if (stopIfAgeBlocked()) return

        /*
         * Which app this came from, for the title. `referrer` is the sending package when
         * the share sheet supplies one; its label is what the user would recognise
         * ("Photos", not "com.google.android.apps.photos").
         */
        val sourceApp = referrer?.host?.let { pkg ->
            runCatching {
                packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
            }.getOrNull()
        }

        /*
         * Staging touches the disk, so it cannot run on the main thread, and it must not be
         * tied to this activity's lifetime in case the sheet is dismissed mid-copy. It runs
         * against the application context and reports back to the screen when done.
         */
        val appContext = applicationContext
        thread {
            val files = Staging.stageAll(appContext, uris, jobId)
            // Closed while copying: [onDestroy]'s clear may have run before the files were
            // written, so the copy that finished after it goes here.
            if (discarded) Staging.clear(appContext, jobId)
            val derived = Staging.deriveTitle(subject, files, text, sourceApp)
            runOnUiThread {
                // A finished copy of nothing is not something to Save: iOS leaves Save
                // off and says so (`CaptureModel.staged`). Setting `staged` to the empty
                // list used to enable Save, and the worker then made an empty note.
                if (files.isEmpty() && text.isEmpty()) {
                    problem = getString(R.string.capture_nothing)
                } else {
                    staged = files
                    title = derived
                }
            }
        }

        val prefs = Prefs(this)
        // A sheet the system rebuilt while sign-in was in front keeps what it was before,
        // not what Prefs says now: read afresh, a sign-in made meanwhile would look like
        // one that was already there, and `onResume` would not ask Play after it.
        signedIn = savedInstanceState?.getBoolean(STATE_SIGNED_IN) ?: prefs.isSignedIn

        setContent {
            UnbentTheme {
                val api = remember(signedIn) {
                    if (signedIn) UnbentApi(prefs.instance, prefs.session?.bearer) else null
                }
                CaptureSheet(
                    api = api,
                    staged = staged,
                    hasText = text.isNotEmpty(),
                    isLink = UploadWorker.lonePageUrl(text) != null,
                    problem = problem,
                    initialTitle = title,
                    lastNotebook = prefs.lastNotebook,
                    onSignIn = { startActivity(Intent(this, SignInActivity::class.java)) },
                    onSave = ::save,
                    onDismiss = ::cancel,
                )
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(STATE_SIGNED_IN, signedIn)
    }

    /** Back from sign-in, or from anywhere: the sheet shows the form if there is a session now. */
    override fun onResume() {
        super.onResume()
        if (stopIfAgeBlocked()) return
        val now = Prefs(this).isSignedIn
        /*
         * Signed in just now, by the sign-in screen this sheet opened: ask Play here too.
         * That screen asks on its own `lifecycleScope`, and it finishes the moment it has a
         * cookie, so an answer slower than the sign-in is cancelled with it and records
         * nothing. From the launcher `MainActivity` asks again after sign-in; nothing did
         * here, and the share went out as the account. This sheet stays under the sign-in
         * screen in its task, so its scope outlives the sign-in, and a Minor answer signs
         * out and puts up the blocked screen. Save waits for it (see [save]), since Save
         * closes this sheet and would cancel the check the same way. Only on the change,
         * never for a share made while already signed in, which no other sheet asks for
         * either.
         *
         * A sheet the system destroyed while sign-in was in front comes back through
         * `onCreate` with the signed-out state it saved, so this still sees the change.
         */
        if (now && !signedIn) recheck = checkAgeInBackground { gateFor(this) }
        signedIn = now
    }

    /** True once the copy has finished, whether or not anything landed. Tests wait on this. */
    @VisibleForTesting
    internal fun copyFinished(): Boolean = staged != null || problem != null

    /** What the sheet's Save uses: something is actually there to send. */
    @VisibleForTesting
    internal fun saveEnabled(): Boolean {
        val files = staged
        return problem == null && files != null && (files.isNotEmpty() || text.isNotEmpty())
    }

    /**
     * Saves once the re-check after sign-in has answered, if one is still out.
     *
     * Save closes the sheet, and closing it cancels the check on its `lifecycleScope`: a
     * Save tapped before Play answered sent the share as the account, the hole the
     * re-check exists to close. The wait is bounded by [RECHECK_WAIT_MS] and then saves,
     * because every other failure to hear from Play lets the person in too (`AgeGate`),
     * and a Save that did nothing for good would be worse. A second tap while it waits
     * does nothing, so one share is one upload.
     */
    @VisibleForTesting
    internal fun save(typed: String, notebook: String?, tags: List<String>) {
        if (waitingToSave) return
        val pending = recheck
        if (pending == null || !pending.isActive) return saveNow(typed, notebook, tags)
        waitingToSave = true
        lifecycleScope.launch {
            withTimeoutOrNull(RECHECK_WAIT_MS) { pending.join() }
            waitingToSave = false
            // A Minor answer has already put the blocked screen up and closed this sheet.
            if (!isFinishing) saveNow(typed, notebook, tags)
        }
    }

    private fun saveNow(typed: String, notebook: String?, tags: List<String>) {
        if (stopIfAgeBlocked()) return
        val files = staged ?: return
        // Staging finished with nothing: the sheet has already said so. Reaching here
        // used to enqueue a create of an empty note and post Saved.
        if (files.isEmpty() && text.isEmpty()) return
        // A title cleared by hand gets the derived one back, as the iOS sheet does: otherwise
        // an empty title counts as typed, and it beats the page's own on a clip.
        val title = typed.ifEmpty { this.title }
        Prefs(this).lastNotebook = notebook

        CaptureWork.enqueue(
            applicationContext,
            Data.Builder()
                .putString(UploadWorker.KEY_JOB_ID, jobId)
                .putString(UploadWorker.KEY_TITLE, title)
                // Whether the title is the person's or the one staging derived: a
                // clipped page keeps its own title unless someone typed one over it.
                .putBoolean(UploadWorker.KEY_TITLE_TYPED, title != this.title)
                .putString(UploadWorker.KEY_BODY, text)
                .putString(UploadWorker.KEY_NOTEBOOK, notebook)
                .putStringArray(UploadWorker.KEY_TAGS, tags.toTypedArray())
                .putStringArray(UploadWorker.KEY_FILENAMES, files.map { it.filename }.toTypedArray())
                .putStringArray(UploadWorker.KEY_TYPES, files.map { it.contentType }.toTypedArray())
                .build(),
        )
        // A capture the plan refused earlier goes again with this one: someone sharing
        // again may well have made room since, and if not, each is told so once more.
        CaptureWork.resumeRefused(applicationContext)
        // The toast is the word on screen as the sheet closes; the notification is the
        // one that can turn into "Saved" and be tapped.
        Toast.makeText(this, R.string.saving, Toast.LENGTH_SHORT).show()
        CaptureNotifications.saving(this, jobId, title)
        enqueued = true
        finish()
    }

    /** Dismissed without saving; [onDestroy] takes the copied files away. */
    private fun cancel() = finish()

    /**
     * A sheet that closes for good without handing its files to the upload worker leaves
     * them to nobody, so they go here. Every way out but Save lands here: Cancel, and the
     * age gate's three exits (a block recorded elsewhere seen in `onResume` or at Save,
     * and a Minor answer to the re-check after sign-in, which `blockForAge` finishes).
     * Each of those once called `finish` on its own and the gate's left the copy behind;
     * nothing else would delete it, since the sweep of abandoned copies runs when a share
     * is staged and a blocked phone's shares stop before that. A rebuild goes the same
     * way: the new sheet stages again under a job id of its own, so this one's copy is
     * no one's either.
     */
    override fun onDestroy() {
        super.onDestroy()
        if (enqueued) return
        discarded = true
        val appContext = applicationContext
        val id = jobId
        thread { Staging.clear(appContext, id) }
    }

    companion object {
        /** Where the re-check after sign-in asks Play. A parameter so tests can hand in a fake. */
        internal var gateFor: (Context) -> AgeGate = { AgeGate.forApp(it) }

        /**
         * How long Save waits on that re-check. Play answers in well under a second where
         * it answers at all; this only stops a Play that never answers holding the share.
         */
        private const val RECHECK_WAIT_MS = 5_000L

        private const val STATE_SIGNED_IN = "signedIn"
    }

    /** Both share shapes, normalized to a list. */
    private fun extractUris(intent: Intent): List<Uri> = when (intent.action) {
        Intent.ACTION_SEND -> listOfNotNull(intent.parcelableExtra(Intent.EXTRA_STREAM))
        Intent.ACTION_SEND_MULTIPLE -> intent.parcelableArrayListExtra(Intent.EXTRA_STREAM)
        else -> emptyList()
    }

    @Suppress("DEPRECATION")
    private fun Intent.parcelableExtra(name: String): Uri? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getParcelableExtra(name, Uri::class.java)
        } else {
            getParcelableExtra(name)
        }

    @Suppress("DEPRECATION")
    private fun Intent.parcelableArrayListExtra(name: String): List<Uri> =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getParcelableArrayListExtra(name, Uri::class.java).orEmpty()
        } else {
            getParcelableArrayListExtra<Uri>(name).orEmpty()
        }
}
