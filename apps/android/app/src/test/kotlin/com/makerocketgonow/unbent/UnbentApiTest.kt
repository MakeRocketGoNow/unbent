package com.makerocketgonow.unbent

import com.makerocketgonow.unbent.api.ApiException
import com.makerocketgonow.unbent.api.UnbentApi
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * The exact bytes this client puts on the wire.
 *
 * Worth pinning because every one of these was a requirement discovered in the server: the
 * bearer header, the `Origin` header Better Auth's CSRF check demands, the percent-encoded
 * `X-Filename`, the `link=1` flag without which a shared file is stored but invisible in
 * the note, and a PATCH that names only the fields it means to change.
 */
class UnbentApiTest {

    @get:Rule val temp = TemporaryFolder()

    private lateinit var server: MockWebServer
    private lateinit var api: UnbentApi

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        api = UnbentApi(server.url("/").toString().trimEnd('/'), "test-token")
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private val note = """{"id":"note-1","title":"Receipt","body":"","updatedAt":1,"createdAt":1,"tags":[],"notebook":null}"""

    @Test
    fun `createNote posts the title and returns the note`() {
        server.enqueue(MockResponse().setResponseCode(201).setBody(note))

        assertEquals("note-1", api.createNote("Receipt", "some text").id)

        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/api/notes", req.path)
        assertEquals("Bearer test-token", req.getHeader("Authorization"))
        // Better Auth rejects a request with no trusted Origin as CSRF.
        assertTrue(req.getHeader("Origin")!!.startsWith("http://"))

        val body = req.body.readUtf8()
        assertTrue(body.contains("\"title\":\"Receipt\""))
        assertTrue(body.contains("\"body\":\"some text\""))
        // Notebook is deliberately absent: captures land in the inbox (unfiled).
        assertFalse(body.contains("notebook"))
    }

    @Test
    fun `createNote files and tags the note when asked to`() {
        server.enqueue(MockResponse().setResponseCode(201).setBody(note))

        api.createNote("Receipt", tags = listOf("Invoice", "2026"), notebook = "Taxes")

        val body = server.takeRequest().body.readUtf8()
        assertTrue(body.contains("\"tags\":[\"Invoice\",\"2026\"]"))
        assertTrue(body.contains("\"notebook\":\"Taxes\""))
    }

    @Test
    fun `createNote sends the id the caller chose, so a retry finds the same note`() {
        server.enqueue(MockResponse().setResponseCode(200).setBody(note))

        api.createNote("Receipt", id = "11111111-1111-4111-8111-111111111111")

        assertTrue(server.takeRequest().body.readUtf8().contains("\"id\":\"11111111-1111-4111-8111-111111111111\""))
    }

    @Test
    fun `clipLink asks the server to read the page, filed where the capture was`() {
        server.enqueue(
            MockResponse().setResponseCode(201)
                .setBody("""{"id":"note-2","title":"An article","body":"Clipped from…","updatedAt":1,"createdAt":1,"tags":["read"],"notebook":"Reading","clip":{"images":{"stored":2,"failed":[]}}}"""),
        )

        val note = api.clipLink("https://example.com/a-slug", tags = listOf("read"), notebook = "Reading", id = "22222222-2222-4222-8222-222222222222")
        // The page's title is the note's; `clip.images` beside the note is left unread.
        assertEquals("An article", note.title)
        assertEquals("note-2", note.id)

        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/api/clip", req.path)
        assertEquals("Bearer test-token", req.getHeader("Authorization"))
        val body = req.body.readUtf8()
        assertTrue(body.contains("\"url\":\"https://example.com/a-slug\""))
        assertTrue(body.contains("\"id\":\"22222222-2222-4222-8222-222222222222\""))
        assertTrue(body.contains("\"tags\":[\"read\"]"))
        assertTrue(body.contains("\"notebook\":\"Reading\""))
        // No title: the page's own is wanted unless the person typed one.
        assertFalse(body.contains("title"))
    }

    @Test
    fun `clipLink sends a title only when given one`() {
        server.enqueue(MockResponse().setResponseCode(201).setBody(note))
        api.clipLink("https://example.com/", title = "My name for it")
        assertTrue(server.takeRequest().body.readUtf8().contains("\"title\":\"My name for it\""))
    }

    @Test
    fun `a clip the server refused carries its status and code`() {
        server.enqueue(
            MockResponse().setResponseCode(415)
                .setBody("""{"error":"That address is a PDF, not a page","code":"NOT_A_PAGE"}"""),
        )
        try {
            api.clipLink("https://example.com/file.pdf")
            fail("expected ApiException")
        } catch (e: ApiException) {
            assertEquals(415, e.status)
            assertEquals("NOT_A_PAGE", e.code())
            assertEquals("That address is a PDF, not a page", e.serverMessage())
        }
    }

    @Test
    fun `a field the server adds later does not break decoding`() {
        server.enqueue(
            MockResponse().setResponseCode(200)
                .setBody("""{"id":"n","title":"T","body":"b","updatedAt":1,"createdAt":1,"brandNew":true}"""),
        )
        assertEquals("b", api.createNote("T", "b").body)
    }

    @Test
    fun `listTags reads each tag's stored colour, and tolerates a server without one`() {
        server.enqueue(
            MockResponse().setResponseCode(200)
                .setBody("""{"tags":[{"id":"t1","name":"garden","count":3,"color":3},{"id":"t2","name":"old","count":1}]}"""),
        )
        val tags = api.listTags()
        assertEquals(listOf("garden", "old"), tags.map { it.name })
        assertEquals(3, tags[0].color)
        assertNull(tags[1].color)
    }

    @Test
    fun `me reports no user rather than failing when the session is gone`() {
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"user":null}"""))
        assertNull(api.me())

        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"user":{"id":"u1","email":"a@b.c","name":"A"}}"""))
        assertEquals("a@b.c", api.me()?.email)
    }

    /**
     * The server answers 503 when it could not check the session at all: a lookup that
     * stalled, or a session store that failed. `MainActivity.checkSession` keeps the stored
     * session on anything but a 401, so this must throw with its status, never read as the
     * null user above, which signs the phone out.
     */
    @Test
    fun `me fails rather than reporting no user when the session could not be checked`() {
        server.enqueue(
            MockResponse().setResponseCode(503).setHeader("Retry-After", "60")
                .setBody("""{"error":"Your session could not be checked right now. Try again shortly."}"""),
        )
        try {
            api.me()
            fail("expected ApiException")
        } catch (e: ApiException) {
            assertEquals(503, e.status)
        }
    }

    @Test
    fun `listAttachments reads the note's files`() {
        server.enqueue(
            MockResponse().setResponseCode(200)
                .setBody("""{"files":[{"filename":"a.pdf","contentType":"application/pdf","size":12}]}"""),
        )

        val files = api.listAttachments("note-1")
        assertEquals(1, files.size)
        assertEquals("a.pdf", files[0].filename)

        val req = server.takeRequest()
        assertEquals("GET", req.method)
        assertEquals("/api/notes/note-1/files", req.path)
    }

    @Test
    fun `uploadFile streams to the note and asks the server to link it`() {
        server.enqueue(
            MockResponse().setResponseCode(201)
                .setBody("""{"filename":"a.pdf","path":"files/a.pdf","indexing":"server"}"""),
        )

        val file = temp.newFile("a.pdf").apply { writeText("%PDF-1.4 hello") }
        val uploaded = api.uploadFile("note-1", file, "a.pdf", "application/pdf")
        assertEquals("a.pdf", uploaded.filename)
        assertEquals(true, uploaded.indexedByServer)

        val req = server.takeRequest()
        assertEquals("PUT", req.method)
        assertEquals("/api/notes/note-1/files?link=1", req.path)
        assertEquals("a.pdf", req.getHeader("X-Filename"))
        assertEquals("application/pdf", req.getHeader("Content-Type"))
        assertEquals("%PDF-1.4 hello", req.body.readUtf8())
    }

    @Test
    fun `uploadFile percent-encodes a filename with spaces and accents`() {
        // An older server says nothing about indexing; that reads as "not by the server".
        server.enqueue(MockResponse().setResponseCode(201).setBody("""{"filename":"Café Bill.pdf"}"""))

        val file = temp.newFile("x.pdf").apply { writeText("x") }
        val uploaded = api.uploadFile("note-1", file, "Café Bill.pdf", "application/pdf")
        assertEquals(false, uploaded.indexedByServer)

        // A raw header may not carry non-ASCII; the server undoes this with decodeURIComponent.
        // A `+` for the space would have been stored as a plus (see encodeFilenameHeader).
        assertEquals("Caf%C3%A9%20Bill.pdf", server.takeRequest().getHeader("X-Filename"))
    }

    @Test
    fun `a space in a filename is percent-encoded, not a plus`() {
        // Form encoding would have written the spaces as `+`; the server stores those.
        assertEquals(
            "Report%20%28final%29%20v2.pdf",
            UnbentApi.encodeFilenameHeader("Report (final) v2.pdf"),
        )
        // A plus already in the name stays a plus after the server decodes `%2B`.
        assertEquals("a%2Bb.pdf", UnbentApi.encodeFilenameHeader("a+b.pdf"))
    }

    @Test
    fun `a failed upload surfaces its status so 401 can be told apart`() {
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":"Unauthorized"}"""))

        val file = temp.newFile("b.txt").apply { writeText("b") }
        try {
            api.uploadFile("note-1", file, "b.txt", "text/plain")
            fail("expected ApiException")
        } catch (e: ApiException) {
            assertEquals(401, e.status)
        }
    }

    @Test
    fun `the server's own explanation is readable from a refusal`() {
        server.enqueue(MockResponse().setResponseCode(413).setBody("""{"error":"Attachment exceeds 95MB limit"}"""))

        val file = temp.newFile("big.bin").apply { writeText("x") }
        try {
            api.uploadFile("note-1", file, "big.bin", "application/octet-stream")
            fail("expected ApiException")
        } catch (e: ApiException) {
            assertEquals(413, e.status)
            assertEquals("Attachment exceeds 95MB limit", e.serverMessage())
        }
    }

    @Test
    fun `a refusal carries the server's Retry-After, and one without it carries none`() {
        server.enqueue(
            MockResponse().setResponseCode(503).setHeader("Retry-After", "60")
                .setBody("""{"error":"Service unavailable"}"""),
        )
        server.enqueue(MockResponse().setResponseCode(503).setBody("""{"error":"Reading images is not set up"}"""))

        val first = runCatching { api.createNote("a", "") }.exceptionOrNull() as ApiException
        assertEquals(503, first.status)
        assertEquals("60", first.retryAfter)

        val second = runCatching { api.createNote("b", "") }.exceptionOrNull() as ApiException
        assertEquals(503, second.status)
        assertNull(second.retryAfter)
    }
}
