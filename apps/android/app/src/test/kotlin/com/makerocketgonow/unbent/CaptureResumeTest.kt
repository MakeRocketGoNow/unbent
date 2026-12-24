package com.makerocketgonow.unbent

import androidx.work.Data
import com.makerocketgonow.unbent.share.CaptureRefusal
import com.makerocketgonow.unbent.share.CaptureResume
import com.makerocketgonow.unbent.share.CaptureWork
import com.makerocketgonow.unbent.share.KeptCapture
import com.makerocketgonow.unbent.share.UploadWorker
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * A capture that fails mid-upload must resume the same note, not create another.
 *
 * WorkManager retries [com.makerocketgonow.unbent.share.UploadWorker] from the top after a
 * dropped radio. These are the facts that retry reads: which note already exists, which
 * files are already on it, and how many attempts the server turned away as unavailable.
 */
class CaptureResumeTest {

    @get:Rule val temp = TemporaryFolder()

    @Test
    fun `a directory with no sidecar has no note yet`() {
        assertNull(CaptureResume.readNoteId(temp.root))
    }

    @Test
    fun `the note id written after create is the one a retry reads`() {
        CaptureResume.writeNoteId(temp.root, "note-abc")
        assertEquals("note-abc", CaptureResume.readNoteId(temp.root))
    }

    @Test
    fun `write creates the directory, so a text-only capture still has somewhere to remember`() {
        val dir = File(temp.root, "shares/job-1")
        CaptureResume.writeNoteId(dir, "note-xyz")
        assertEquals("note-xyz", CaptureResume.readNoteId(dir))
    }

    /** The id a note will have is picked once and sent on every attempt; see [CaptureResume.chosenNoteId]. */
    @Test
    fun `the id chosen for the note is the same on every attempt, and is not a note that exists`() {
        val dir = File(temp.root, "shares/job-2")
        val first = CaptureResume.chosenNoteId(dir)
        assertEquals(first, CaptureResume.chosenNoteId(dir))
        // A lowercase UUID, the form the server's check accepts.
        assertEquals(first, first.lowercase())
        assertEquals(36, first.length)
        // Choosing an id says nothing about the note being on the server.
        assertNull(CaptureResume.readNoteId(dir))
    }

    @Test
    fun `blank sidecar is treated as missing rather than as an id`() {
        File(temp.root, ".note-id").writeText("  \n")
        assertNull(CaptureResume.readNoteId(temp.root))
    }

    @Test
    fun `a capture the server has not turned away has spent no waits`() {
        assertEquals(0, CaptureResume.unavailableAttempts(temp.root))
    }

    @Test
    fun `each 503 is counted once, and a retry reads the total`() {
        val dir = File(temp.root, "shares/job-2")
        assertEquals(1, CaptureResume.recordUnavailable(dir))
        assertEquals(2, CaptureResume.recordUnavailable(dir))
        assertEquals(2, CaptureResume.unavailableAttempts(dir))
        // The note id beside it is a separate fact and survives the count.
        CaptureResume.writeNoteId(dir, "note-1")
        assertEquals(3, CaptureResume.recordUnavailable(dir))
        assertEquals("note-1", CaptureResume.readNoteId(dir))
    }

    @Test
    fun `files already on the note are not uploaded again`() {
        assertEquals(
            listOf("b.jpg"),
            CaptureResume.pendingFilenames(arrayOf("a.pdf", "b.jpg"), listOf("a.pdf")),
        )
    }

    @Test
    fun `a first attempt has everything still to upload`() {
        assertEquals(
            listOf("a.pdf", "b.jpg"),
            CaptureResume.pendingFilenames(arrayOf("a.pdf", "b.jpg"), emptyList()),
        )
    }

    @Test
    fun `a fully landed capture has nothing left`() {
        assertEquals(
            emptyList<String>(),
            CaptureResume.pendingFilenames(arrayOf("a.pdf"), listOf("a.pdf")),
        )
    }

    @Test
    fun `a capture the plan refused keeps what the next attempt needs`() {
        val dir = temp.newFolder("job")
        assertFalse(CaptureResume.wasRefused(dir))
        assertNull(CaptureResume.refusedJob(dir))

        // What landed before the refusal: the note, and three waits on a busy server.
        CaptureResume.writeNoteId(dir, "note-1")
        repeat(3) { CaptureResume.recordUnavailable(dir) }
        val input = byteArrayOf(1, 2, 3)
        val kept = KeptCapture(CaptureRefusal.STORAGE_FULL.name, "https://notes.example.com", account = "user-1", at = 5_000)
        CaptureResume.keepRefused(dir, input, kept)

        assertTrue(CaptureResume.wasRefused(dir))
        assertArrayEquals(input, CaptureResume.refusedJob(dir))
        // Where it was shared to and as whom, which a resend weeks later is held to.
        assertEquals(kept, CaptureResume.kept(dir))
        // The note is found again, so the next attempt uploads to it rather than making another.
        assertEquals("note-1", CaptureResume.readNoteId(dir))
        // The count belonged to the job that failed; the next one's attempts start at nought.
        assertEquals(0, CaptureResume.unavailableAttempts(dir))
    }

    @Test
    fun `a kept capture is given up on at the first refusal past thirty days from its first`() {
        val day = 24 * 60 * 60 * 1000L
        val first = KeptCapture(CaptureRefusal.PLAN_ENDED.name, "https://notes.example.com", at = 10 * day)
        assertEquals(10 * day, first.since)
        // Refused again and again: the last refusal moves, the first does not.
        val later = first.copy(at = 39 * day, count = 12)
        assertFalse(later.expired(39 * day))
        assertTrue(later.copy(at = 41 * day).expired(41 * day))
    }

    @Test
    fun `when a kept capture is ended at thirty days, the others past theirs end with it`() {
        val day = 24 * 60 * 60 * 1000L
        val now = 100 * day
        fun kept(name: String, since: Long, refusal: CaptureRefusal = CaptureRefusal.PLAN_ENDED, account: String? = "user-1") =
            temp.newFolder(name).also {
                CaptureResume.keepRefused(
                    it, byteArrayOf(1),
                    KeptCapture(refusal.name, "https://notes.example.com", account, at = now - day, since = since),
                )
            }
        val ended = kept("ended", since = now - 40 * day)
        val alsoOld = kept("also-old", since = now - 35 * day)
        kept("recent", since = now - 5 * day)
        kept("another-reason", since = now - 35 * day, refusal = CaptureRefusal.STORAGE_FULL)
        kept("another-account", since = now - 35 * day, account = "user-2")

        val dirs = temp.root.listFiles().orEmpty().toList()
        assertEquals(listOf(alsoOld), CaptureWork.expiredWith(dirs, ended, CaptureResume.kept(ended)!!, now))
    }

    /**
     * WorkManager's input is 10KB. A shared article or mail as text is often more, and
     * putting it there threw on Save. The text lives beside the staged files instead.
     */
    @Test
    fun `a long shared text is kept on disk, where WorkManager's input cannot hold it`() {
        val dir = temp.newFolder("job-body")
        val text = "A paragraph of a shared article.\n".repeat(400)
        assertTrue(text.length > Data.MAX_DATA_BYTES)

        try {
            Data.Builder().putString(UploadWorker.KEY_BODY, text).build()
            fail("WorkManager should refuse more than ${Data.MAX_DATA_BYTES} bytes")
        } catch (_: IllegalStateException) {
            // the cap this sidecar exists to stay under
        }

        CaptureResume.writeBody(dir, text)
        assertEquals(text, CaptureResume.readBody(dir))

        val input = Data.Builder()
            .putString(UploadWorker.KEY_JOB_ID, "job-body")
            .putString(UploadWorker.KEY_TITLE, "Shared article")
            .build()
        assertTrue(input.toByteArray().size < Data.MAX_DATA_BYTES)
    }

    @Test
    fun `a capture with no shared text has no body sidecar`() {
        assertNull(CaptureResume.readBody(temp.newFolder("photos")))
    }

    /** A clip kept by this build has its address on disk, not in the job input. */
    @Test
    fun `a clip is still a clip when its address is on disk`() {
        val dir = temp.newFolder("clip")
        CaptureResume.writeBody(dir, "https://example.com/a-slug")
        val input = Data.Builder()
            .putString(UploadWorker.KEY_JOB_ID, "clip")
            .putStringArray(UploadWorker.KEY_FILENAMES, emptyArray())
            .build()
        assertTrue(CaptureWork.isClip(input, dir))
    }

    /** A capture kept by an earlier build still carries the address in the job input. */
    @Test
    fun `a clip kept by an earlier build is still a clip from its job input`() {
        val dir = temp.newFolder("legacy-clip")
        val input = Data.Builder()
            .putString(UploadWorker.KEY_JOB_ID, "legacy-clip")
            .putString(UploadWorker.KEY_BODY, "https://example.com/a-slug")
            .putStringArray(UploadWorker.KEY_FILENAMES, emptyArray())
            .build()
        assertTrue(CaptureWork.isClip(input, dir))
    }

    @Test
    fun `a share of files is not a clip even when it also has a link in the text`() {
        val dir = temp.newFolder("files-and-link")
        CaptureResume.writeBody(dir, "https://example.com/a-slug")
        val input = Data.Builder()
            .putStringArray(UploadWorker.KEY_FILENAMES, arrayOf("scan.pdf"))
            .build()
        assertFalse(CaptureWork.isClip(input, dir))
    }
}
