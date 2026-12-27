import Foundation

/*
 * What a capture is called, and where its files wait.
 *
 * Shared content is copied into the App Group's container before the share sheet closes:
 * the files a share hands over are temporary copies that go when the extension does, and
 * the upload happens later, in another process. Everything here is the part of that with
 * no system sheet in it (names, the title, the directory) so it runs under `swift test`.
 *
 * The Android app's half is `Staging.kt`, and the rules are the same because they come
 * from the server: the API refuses path separators, `.`, `..` and leading dots, and a
 * refused name loses the file for a reason the person cannot act on.
 */

public enum CaptureNaming {
    /// Forces a name the API will accept.
    ///
    /// Names arriving from other apps are arbitrary: sometimes absent, sometimes a whole
    /// path.
    public static func sanitize(_ raw: String?, index: Int, fallbackExtension: String) -> String {
        var candidate = raw ?? ""
        if let slash = candidate.lastIndex(where: { $0 == "/" || $0 == "\\" }) {
            candidate = String(candidate[candidate.index(after: slash)...])
        }
        candidate = String(String.UnicodeScalarView(candidate.unicodeScalars.filter { $0.value > 0x1f }))
        candidate = candidate.trimmingCharacters(in: .whitespaces)
        while candidate.hasPrefix(".") { candidate.removeFirst() }

        guard !candidate.isEmpty else { return "capture-\(index + 1).\(fallbackExtension)" }
        return capLength(candidate.contains(".") ? candidate : "\(candidate).\(fallbackExtension)")
    }

    /// Bounds the whole name, extension included.
    ///
    /// The API caps a filename at 255 characters, and truncating the stem while keeping
    /// the suffix means a 400-character name from another app still arrives as something
    /// the server accepts and the person can recognise.
    static func capLength(_ name: String, max: Int = 200) -> String {
        guard name.count > max else { return name }
        let (stem, ext) = split(name)
        if ext.isEmpty || ext.count > 12 { return String(name.prefix(max)) }
        return String(stem.prefix(max - ext.count - 1)) + "." + ext
    }

    /// Distinct names within one share, so two "image.jpg" do not land on one file, in
    /// the staging directory or on the note.
    ///
    /// Compared without case: the phone's file system is case-insensitive, so `Scan.pdf`
    /// after `scan.pdf` would otherwise be the same file written twice.
    public static func uniquify(_ name: String, used: inout Set<String>) -> String {
        if used.insert(name.lowercased()).inserted { return name }
        let (stem, ext) = split(name)
        var n = 2
        while true {
            let candidate = ext.isEmpty ? "\(stem)-\(n)" : "\(stem)-\(n).\(ext)"
            if used.insert(candidate.lowercased()).inserted { return candidate }
            n += 1
        }
    }

    /// The JPEG's name for a photo that was transcoded: the original's stem, and `.jpg`.
    ///
    /// The extension is load-bearing, not cosmetic: a name still ending `.HEIC` on JPEG
    /// bytes is taken for HEIC wherever a type is read from the name, and the server
    /// does not serve HEIC inline.
    public static func jpegName(_ raw: String?, index: Int) -> String {
        split(sanitize(raw, index: index, fallbackExtension: "jpg")).stem + ".jpg"
    }

    /// The stem and the extension, split at the last dot. A name with none is all stem.
    static func split(_ name: String) -> (stem: String, ext: String) {
        guard let dot = name.lastIndex(of: ".") else { return (name, "") }
        return (String(name[..<dot]), String(name[name.index(after: dot)...]))
    }

    /// A title for the note.
    ///
    /// The subject when the sending app supplies one (a page's title, a mail's subject),
    /// otherwise the single file's own name, a link's host, the text's first line, and
    /// last the date: an untitled note is much harder to find later than one named for
    /// the afternoon it arrived.
    ///
    /// Android also credits the app a share came from (", via Chrome"). iOS does not tell
    /// an extension who invoked it, so there is nothing to credit.
    public static func deriveTitle(
        subject: String?,
        filenames: [String],
        text: String? = nil,
        now: Date = Date(),
        timeZone: TimeZone = .current
    ) -> String {
        if let subject = subject?.trimmingCharacters(in: .whitespacesAndNewlines), !subject.isEmpty {
            return String(subject.prefix(200))
        }

        // A lone file: its own name, which the person chose or the camera dated.
        if filenames.count == 1 {
            let stem = split(filenames[0]).stem
            if !stem.isEmpty { return String(stem.prefix(200)) }
        }

        let body = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !body.isEmpty {
            // A shared link. The host is what someone would recognise a month later: the
            // full address is unreadable in a list, and its path is usually a slug or an id.
            if let host = hostOf(body) { return host }
            // Plain text: its first line, which is how a note would title itself anyway.
            let first = body.split(whereSeparator: \.isNewline).first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
            if !first.isEmpty { return String(first.prefix(200)) }
        }

        let stamp = DateFormatter()
        stamp.locale = Locale(identifier: "en_US_POSIX")
        stamp.timeZone = timeZone
        stamp.dateFormat = "yyyy-MM-dd HH:mm"
        return "Capture \(stamp.string(from: now))"
    }

    /// The host of the first URL in some text, without the www. Nil when there is none.
    public static func hostOf(_ text: String) -> String? {
        guard
            let range = text.range(of: #"https?://\S+"#, options: .regularExpression),
            var host = URLComponents(string: String(text[range]))?.host,
            !host.isEmpty
        else { return nil }
        if host.hasPrefix("www.") { host.removeFirst(4) }
        return host.isEmpty ? nil : host
    }

    /// "2 photos · 1 PDF", "Web page" or "Text": what the sheet says was
    /// shared.
    ///
    /// - Parameter link: the text is a web address and nothing else, which an instance
    ///   with the clipper reads and keeps as the page (`CaptureJob.Clip`). A page shared
    ///   from a browser was reading "Text", which is not what anyone thinks they shared.
    public static func summary(contentTypes: [String], hasText: Bool, link: Bool = false) -> String {
        let photos = contentTypes.filter { $0.hasPrefix("image/") }.count
        let pdfs = contentTypes.filter { $0 == "application/pdf" }.count
        let others = contentTypes.count - photos - pdfs
        var parts: [String] = []
        if photos > 0 { parts.append(photos == 1 ? "1 photo" : "\(photos) photos") }
        if pdfs > 0 { parts.append(pdfs == 1 ? "1 PDF" : "\(pdfs) PDFs") }
        if others > 0 { parts.append(others == 1 ? "1 file" : "\(others) files") }
        if hasText && contentTypes.isEmpty { parts.append(link ? "Web page" : "Text") }
        return parts.joined(separator: " · ")
    }

    /// Whether `text` is one web address and nothing else: http or https, a host, and no
    /// whitespace, after the newlines a browser's share puts around it. The same rule as
    /// `UploadWorker.lonePageUrl` on Android, though the platforms' parsers differ on odd
    /// addresses (a `|` in a query, an underscore in a host), where one phone may clip what
    /// the other files as the link. Either way the link is kept.
    public static func isLonePageUrl(_ text: String) -> Bool {
        let one = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !one.isEmpty, one.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else { return false }
        guard let components = URLComponents(string: one), let scheme = components.scheme?.lowercased() else { return false }
        return (scheme == "http" || scheme == "https") && !(components.host ?? "").isEmpty
    }
}

/// Where captures wait: one directory per capture, under `shares/` in the App Group's
/// container, holding its files and the record of what to do with them (`CaptureJob`).
///
/// The group's container rather than either process's own, because three things read it:
/// the extension that stages, the app that finishes the job, and the system's upload
/// daemon, which is handed files by path and reads them after both have gone.
public struct CaptureStore: Sendable {
    public let root: URL

    /// - Parameter container: the App Group's container.
    public init(container: URL) {
        root = container.appendingPathComponent("shares", isDirectory: true)
    }

    public func directory(_ jobId: String) -> URL {
        root.appendingPathComponent(jobId, isDirectory: true)
    }

    /// Until first unlock, not Complete (readable only while the phone is unlocked).
    /// The system's uploader reads these with the phone locked in a pocket.
    ///
    /// A directory's class is not inherited. `copyItem` keeps the source's, and a JPEG
    /// ImageIO writes is Complete too, so every file the daemon will read has to have
    /// this put on it after it lands (`protectForUpload`). The create JSON and the job
    /// record already write it as a `Data.WritingOptions` flag.
    public static let uploadProtection: [FileAttributeKey: Any] = [
        .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
    ]

    /// Puts [uploadProtection] on a file already on disk. A failure is not fatal: the
    /// file is still there, and an upload while the phone is unlocked can still send it.
    public static func protectForUpload(_ url: URL) {
        try? FileManager.default.setAttributes(uploadProtection, ofItemAtPath: url.path)
    }

    /// Makes the capture's directory, with the file protection an upload needs.
    ///
    /// Until first unlock, not the default of "while unlocked": the system uploads these
    /// with the phone locked in a pocket, and a file it cannot open then fails the upload.
    public func create(_ jobId: String) throws -> URL {
        let directory = directory(jobId)
        try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: true,
            attributes: Self.uploadProtection
        )
        return directory
    }

    /// Cleanup once a capture is saved, given up on, or cancelled.
    public func clear(_ jobId: String) {
        try? FileManager.default.removeItem(at: directory(jobId))
    }

    /// The ids of the captures on disk.
    public func jobIds() -> [String] {
        let entries = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.isDirectoryKey])) ?? []
        return entries
            .filter { (try? $0.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true }
            .map(\.lastPathComponent)
            .sorted()
    }

    /// Deletes captures nothing has touched for a long time, and returns the ones that
    /// were someone's to be told about.
    ///
    /// `clear` is the cleanup, and every way a capture ends calls it. This is for the two
    /// that never get there, and they are told apart by whether Save was tapped, which
    /// is whether there is a record:
    ///
    /// - No record: a sheet whose extension was killed before Save or Cancel. Nobody is
    ///   waiting for it. Gone after three days, silently.
    /// - A record: a capture someone saved, which is waiting for a sign-in (made signed
    ///   out, or refused for a lapsed session) or for the plan to have room
    ///   (`CaptureJob.refused`), and was told it would be saved. Kept for thirty days
    ///   (sixty for one the plan refused; see `refused`), and returned when it goes so
    ///   the caller can say it was not. It was three days and silent for these too,
    ///   which broke the sheet's own promise.
    ///
    /// Touched means any file in it. A capture that is being retried is never swept by
    /// either limit: its record is rewritten on every attempt, so the longest it goes
    /// untouched is one wait (`CaptureJob.longestWait`, six hours).
    @discardableResult
    public func sweepAbandoned(now: Date = Date()) -> [CaptureJob] {
        let fm = FileManager.default
        var givenUp: [CaptureJob] = []
        for jobId in jobIds() {
            let directory = directory(jobId)
            let inside = (try? fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.contentModificationDateKey], options: [])) ?? []
            let touched = (inside + [directory])
                .compactMap { try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate }
                .max() ?? .distantPast
            let record = CaptureJob.load(from: directory)
            let limit = record == nil ? Self.abandoned : record?.refused == nil ? Self.unclaimed : Self.refused
            guard now.timeIntervalSince(touched) > limit else { continue }
            try? fm.removeItem(at: directory)
            if let record { givenUp.append(record) }
        }
        return givenUp
    }

    /// How long a sheet nobody finished is kept.
    static let abandoned: TimeInterval = 3 * 24 * 60 * 60

    /// How long a saved capture waits for a sign-in.
    static let unclaimed: TimeInterval = 30 * 24 * 60 * 60

    /// How long a capture the plan refused goes untouched before the sweep takes it:
    /// twice what it is kept for. It is ended at thirty days by its own next refusal
    /// (`CaptureJob.keptLongEnough`), so its last act is an asking; this is for one that
    /// is never asked about again, on an instance nobody signed back in to.
    static let refused: TimeInterval = 2 * CaptureJob.keptLongEnough
}
