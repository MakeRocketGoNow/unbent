package com.makerocketgonow.unbent

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Intent
import android.content.pm.ProviderInfo
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import androidx.test.core.app.ApplicationProvider
import com.makerocketgonow.unbent.share.ShareActivity
import com.makerocketgonow.unbent.share.Staging
import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowContentResolver

/**
 * Copying a share onto disk, and what Save does when that copy comes to nothing.
 *
 * iOS keeps a HEIC it cannot decode and leaves Save off when the intake is empty.
 * Android used to swallow the failed copy, enable Save on the empty list, and create
 * a note with no file.
 */
@RunWith(RobolectricTestRunner::class)
class ShareStagingTest {

    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()

    @Before
    fun registerProvider() {
        ShareStreamProvider.reset()
        val provider = ShareStreamProvider()
        provider.attachInfo(
            context,
            ProviderInfo().apply {
                authority = ShareStreamProvider.AUTHORITY
                enabled = true
                exported = true
            },
        )
        ShadowContentResolver.registerProviderInternal(ShareStreamProvider.AUTHORITY, provider)
    }

    @After
    fun resetProvider() {
        ShareStreamProvider.reset()
    }

    @Test
    fun `a readable file is copied under its own name`() {
        ShareStreamProvider.mime = "application/pdf"
        ShareStreamProvider.displayName = "Report (final) v2.pdf"
        ShareStreamProvider.bytes = "%PDF-1.4".toByteArray()

        val staged = Staging.stageAll(context, listOf(ShareStreamProvider.uri()), "job-pdf")

        assertEquals(1, staged.size)
        assertEquals("Report (final) v2.pdf", staged[0].filename)
        assertEquals("application/pdf", staged[0].contentType)
        assertEquals("%PDF-1.4", staged[0].file.readText())
    }

    @Test
    fun `a HEIC the decoder cannot read is kept as it is`() {
        ShareStreamProvider.mime = "image/heic"
        ShareStreamProvider.displayName = "broken.heic"
        ShareStreamProvider.bytes = "not an image".toByteArray()

        val staged = Staging.stageAll(context, listOf(ShareStreamProvider.uri()), "job-heic")

        assertEquals(1, staged.size)
        assertEquals("broken.heic", staged[0].filename)
        assertEquals("image/heic", staged[0].contentType)
        assertEquals("not an image", staged[0].file.readText())
        assertFalse(File(staged[0].file.parentFile, "broken.jpg").exists())
    }

    @Test
    fun `a URI that cannot be opened is left out of the copy`() {
        ShareStreamProvider.open = false
        ShareStreamProvider.mime = "image/jpeg"
        ShareStreamProvider.displayName = "photo.jpg"

        val staged = Staging.stageAll(context, listOf(ShareStreamProvider.uri()), "job-missing")

        assertEquals(emptyList<String>(), staged.map { it.filename })
    }

    @Test
    fun `a file that never copied does not enable Save`() {
        ShareStreamProvider.open = false
        ShareStreamProvider.mime = "image/jpeg"
        ShareStreamProvider.displayName = "photo.jpg"
        val intent = Intent(Intent.ACTION_SEND)
            .putExtra(Intent.EXTRA_STREAM, ShareStreamProvider.uri())
            .setType("image/jpeg")
        val controller = Robolectric.buildActivity(ShareActivity::class.java, intent).setup()
        val share = controller.get()

        settle { share.copyFinished() }

        assertTrue(share.copyFinished())
        assertFalse(share.saveEnabled())
        share.save("Photos: 2026-12-25 11:04", null, emptyList())
        assertFalse(share.isFinishing)
    }

    @Test
    fun `a text share with no files is still something to Save`() {
        val intent = Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "https://example.com/a-slug")
        val controller = Robolectric.buildActivity(ShareActivity::class.java, intent).setup()
        val share = controller.get()

        settle { share.copyFinished() }

        assertTrue(share.saveEnabled())
    }

    /** Lets the staging thread finish and post to the main looper, for at most a second. */
    private fun settle(done: () -> Boolean) {
        repeat(100) {
            if (done()) return
            Thread.sleep(10)
            shadowOf(Looper.getMainLooper()).idle()
        }
    }
}

/**
 * A share the sending app hands over as a `content://` URI: a type, a name, and bytes,
 * or a grant that will not open.
 */
class ShareStreamProvider : ContentProvider() {
    override fun onCreate() = true

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor {
        val cols = projection ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        val cursor = MatrixCursor(cols)
        val row = Array<Any?>(cols.size) { i ->
            when (cols[i]) {
                OpenableColumns.DISPLAY_NAME -> displayName
                OpenableColumns.SIZE -> bytes.size
                else -> null
            }
        }
        cursor.addRow(row)
        return cursor
    }

    override fun getType(uri: Uri) = mime

    override fun insert(uri: Uri, values: ContentValues?) = null

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0

    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?,
    ) = 0

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor? {
        if (!open) return null
        val file = File.createTempFile("share", ".bin")
        file.writeBytes(bytes)
        file.deleteOnExit()
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    companion object {
        const val AUTHORITY = "com.makerocketgonow.unbent.test.share"

        var mime: String = "application/octet-stream"
        var displayName: String? = "file.bin"
        var bytes: ByteArray = ByteArray(0)
        var open: Boolean = true

        fun uri(): Uri = Uri.parse("content://$AUTHORITY/item")

        fun reset() {
            mime = "application/octet-stream"
            displayName = "file.bin"
            bytes = ByteArray(0)
            open = true
        }
    }
}
