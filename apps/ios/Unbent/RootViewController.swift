import os
import SafariServices
import SwiftUI
import UIKit
import UnbentCore
import UnbentUI
import WebKit

/// The app: either the site, or the screen that signs in to it.
///
/// The site, whole, in one web view (`WebShellController`), with native code only for what
/// a page cannot do on an iPhone: sign-in, saving files, links that leave, and the app's
/// own address and version. It is the Android app's shape (`MainActivity.kt`), for the
/// reason given there: every feature the site gains would otherwise be built a second time.
///
/// This controller holds the two things that outlive either screen (which instance, and
/// the session for it) and swaps between them. Nothing is shown before sign-in: nothing
/// in the app works without a session, so there is nothing to show first.
final class RootViewController: UIViewController {
    private let prefs: AppPrefs
    private let sessions: SessionStoring

    private let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "unbent", category: "app")

    private var shell: WebShellController?
    private var current: UIViewController?

    /// The capture sheet, while one is up, and what it is showing. See `dismissForSignOut`.
    private weak var captureSheet: UIViewController?
    private weak var captureModel: CaptureModel?

    /// What arrived before the first screen was up and has to present something (a
    /// file to capture, a link for Safari, App settings) held until it is. UIKit
    /// refuses to present from a view that is not in a window yet.
    private var waitingForScreen: [() -> Void] = []
    private var appeared = false

    /// The age check under way, if one is. See `checkAge`.
    private var ageCheck: Task<Void, Never>?

    /// Where to go once there is a site to go anywhere on: a note whose notification was
    /// tapped before the view loaded, or while signed out.
    private var pendingPath: String?

    init() {
        // Made as the Share Extension makes them (`Captures`). A build whose group is
        // named but not provisioned still gets a defaults suite, private to the app,
        // and it is the Keychain that then refuses. See `signIn`.
        prefs = Captures.prefs()
        sessions = Captures.sessions()
        super.init(nibName: nil, bundle: nil)
        NotificationCenter.default.addObserver(
            self, selector: #selector(captureSignedOut(_:)), name: AppCaptures.signedOut, object: nil
        )
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not in a storyboard") }

    // The page's colour decides the status bar's, and only the screen showing knows it.
    override var childForStatusBarStyle: UIViewController? { current }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .unbentGround
        // A file half-saved when the app was last killed is not a file.
        SavedFiles.downloads().sweep()
        start()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        appeared = true
        let waiting = waitingForScreen
        waitingForScreen = []
        waiting.forEach { $0() }
    }

    /// Runs `present` now if this controller is on screen, and when it first is otherwise.
    private func onScreen(_ present: @escaping () -> Void) {
        if appeared { present() } else { waitingForScreen.append(present) }
    }

    /// Whatever is showing on top, to present over rather than not at all.
    private var topmost: UIViewController {
        var top: UIViewController = self
        while let presented = top.presentedViewController { top = presented }
        return top
    }

    func becameActive() {
        shell?.becameActive()
    }

    func enteredBackground() {
        shell?.enteredBackground()
    }

    /// The instance the app is pointed at; `Captures.instance` says which that can be.
    private var instance: String { Captures.instance(prefs) }

    /// Goes to `path` on the site: now if the site is up, and otherwise when it next is.
    ///
    /// Every caller is something from outside the app (a notification, a link, a quick
    /// action) so the page is what should show: App settings, a Safari sheet or a preview
    /// left open goes, or the page moved under it and the person saw nothing happen. Not
    /// a capture sheet, which is someone partway through filing a file (see
    /// `dismissForSignOut`).
    func open(path: String) {
        if presentedViewController != nil, captureSheet?.presentingViewController == nil {
            dismiss(animated: false)
        }
        if let shell {
            shell.open(path: path)
        } else {
            pendingPath = path
        }
    }

    /// - Parameter ageChecked: the system has just answered 18 or over, so asking it again
    ///   at once would only be the same question twice, and where it shows a sheet, the
    ///   person answering it twice.
    private func start(ageChecked: Bool = false) {
        // Before anything else is decided: a phone the system has said belongs to a
        // minor shows the blocked screen and builds nothing of the site behind it.
        if prefs.ageBlocked {
            shell = nil
            // No fade: the notes must not stay on screen, or able to talk to the server,
            // after a minor verdict. `show`'s usual crossfade keeps the previous child
            // (the web view) alive until it finishes.
            show(blocked(), animated: false)
            return
        }
        if !ageChecked { checkAge() }
        let origin = instance
        if sessions.session(for: origin) != nil {
            let shell = WebShellController(origin: origin, sessions: sessions, startPath: pendingPath)
            pendingPath = nil
            shell.delegate = self
            self.shell = shell
            show(shell)
            // Quietly, with no prompt: see `CaptureNotifications`. Asked once someone is
            // signed in, since nothing is captured before that.
            CaptureNotifications.request()
            // What was shared while signed out has been waiting for exactly this.
            AppCaptures.queue?.resumeAll()
        } else {
            shell = nil
            show(signIn(origin: origin))
        }
    }

    private func signIn(origin: String) -> UIViewController {
        // The system's sheets stand on this controller's window, whichever screen is up.
        let sheets = SignInSheets { [weak self] in self?.view.window }
        let model = SignInModel(origin: origin, connectScheme: BuildInfo.connectScheme, sheets: sheets) { [weak self] session in
            guard let self else { return false }
            // A block recorded while this sign-in was in flight (a code being checked, a
            // passkey or Apple sheet up) wins: the session it brought is not kept, or the
            // account would stay reachable from the Keychain behind the blocked screen.
            // `blockForAge` has already put that screen up, so there is nothing to start
            // here.
            if self.prefs.ageBlocked { return true }
            // Every way in ends here: the cookie the response set, kept for this instance.
            // If it cannot be kept the sign-in screen stays and says so; starting over
            // would find no session and show the same screen again, emptied, as though
            // nothing had been typed.
            do {
                try self.sessions.save(session, for: origin)
            } catch {
                self.log.error("Could not keep the session: \(String(describing: error), privacy: .public)")
                return false
            }
            // The shell takes a session cookie it finds in the web view for newer than
            // the Keychain's. Straight after a sign-in the opposite is true, so anything
            // left there from before goes first.
            self.clearCookies { [weak self] in self?.start() }
            return true
        }
        let screen = SignInHost(
            model: model,
            onChangeInstance: BuildInfo.isDebug ? { [weak self] in self?.openSettings() } : nil
        )
        return UIHostingController(rootView: screen)
    }

    // MARK: - Age

    /// Asks the system whether the person is under `minimumAge`, beside whatever is
    /// showing, so an adult opening their notes waits on nothing. `AgeGate` says when it
    /// asks (only where a law has the system share an age) and why every failure lets the
    /// person in.
    ///
    /// From `start`, so on every launch and every move between the site and the sign-in
    /// screen, the Android app's two activities; not when the app is brought back to the
    /// screen. Once at a time: a second `start` while a check is out does not start
    /// another, and the one out answers for both.
    /// Run once the controller is on screen, since the system's sheet, where it has one,
    /// is drawn over it.
    private func checkAge() {
        onScreen { [weak self] in
            guard let self, self.ageCheck == nil else { return }
            let gate = AgeGate.system { [weak self] in self?.topmost }
            self.ageCheck = Task { @MainActor [weak self] in
                let verdict = await gate.check()
                self?.ageCheck = nil
                guard let self, ageBlockChange(after: verdict, blocked: self.prefs.ageBlocked) == .block else { return }
                self.blockForAge()
            }
        }
    }

    /// Records the block, signs out, and shows the blocked screen in place of everything.
    ///
    /// The session goes, and the web view's cookies with it, so neither the page nor the
    /// Share Extension can keep acting as the account behind the block; what the system
    /// holds for this instance's captures is forgotten first, as on a sign-out. Whatever
    /// is presented goes too, a capture sheet included: a Save there would only queue the
    /// file for a sign-in that cannot happen, and the sweep removes what it had copied.
    ///
    /// The blocked screen is put up now, not after the cookies finish leaving. Waiting
    /// on `WKWebsiteDataStore.removeData` left the notes on screen and the web view still
    /// able to talk to the server as the account for as long as that call took, after the
    /// system had already said the person is a minor. Before an answer the notes show by
    /// design (`checkAge` runs beside them); once there is one, nothing should go on
    /// acting as the account. Cookies still go, so a later load cannot pick the session
    /// back up; `start` does not wait for them. The Android app swaps the same way, as
    /// soon as the block is recorded.
    private func blockForAge() {
        guard !prefs.ageBlocked else { return }
        prefs.ageBlocked = true
        AppCaptures.queue?.forget(origin: instance)
        sessions.clear(for: instance)
        if presentedViewController != nil { dismiss(animated: false) }
        clearCookies()
        start()
    }

    private func blocked() -> UIViewController {
        let model = AgeBlockedModel()
        model.onCheck = { [weak self, weak model] in
            guard let self, let model, !model.checking else { return }
            model.checking = true
            let gate = AgeGate.system { [weak self] in self?.topmost }
            Task { @MainActor [weak self] in
                let verdict = await gate.check()
                model.checking = false
                // Only a definite answer lifts it (`ageBlockChange` says why).
                guard let self, ageBlockChange(after: verdict, blocked: self.prefs.ageBlocked) == .lift else {
                    model.lastVerdict = verdict
                    return
                }
                self.prefs.ageBlocked = false
                self.start(ageChecked: true)
            }
        }
        model.onDelete = { [weak self] in
            // The instance's own page, in Safari: the existing deletion flow (an emailed
            // link, or how to write to the operator for someone who cannot sign in) and
            // not a second one. The web app's `HOW_TO_DELETE`, the same address Android's
            // blocked screen opens.
            guard let self, let url = URL(string: self.instance + "/delete-my-account") else { return }
            UIApplication.shared.open(url)
        }
        return UIHostingController(rootView: AgeBlockedHost(model: model))
    }

    private func show(_ next: UIViewController, animated: Bool = true) {
        let previous = current
        current = next
        addChild(next)
        next.view.frame = view.bounds
        next.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(next.view)
        next.didMove(toParent: self)
        setNeedsStatusBarAppearanceUpdate()

        guard let previous else { return }
        previous.willMove(toParent: nil)
        if !animated {
            previous.view.removeFromSuperview()
            previous.removeFromParent()
            return
        }
        // A short fade: the two screens share nothing, and a cut between them reads as
        // the app restarting. The age-blocked screen is the one exception: see `start`.
        next.view.alpha = 0
        UIView.animate(withDuration: 0.2) {
            next.view.alpha = 1
        } completion: { _ in
            previous.view.removeFromSuperview()
            previous.removeFromParent()
        }
    }

    // MARK: - Captures

    /// A file opened in the app from another one: the sheet the share extension shows,
    /// here, and the same queue behind its Save.
    ///
    /// The files are copied before anything else, as in the extension and for the same
    /// reason: the address that came with "Open in" is a grant to read another app's
    /// file, and it does not outlive this process.
    func capture(_ urls: [URL]) {
        let files = urls.filter(\.isFileURL)
        // Nothing reaches an account from the blocked screen, a file opened in the app
        // included: it would only wait for a sign-in that cannot happen.
        guard !files.isEmpty, !prefs.ageBlocked else { return }
        // A file that launched the app arrives while the scene is still connecting,
        // before this controller is on screen, and UIKit refuses a sheet presented from
        // a view that is not in a window: nothing showed, and the directory made below
        // was left for the sweep. Held until there is a screen to present on.
        guard appeared else {
            onScreen { [weak self] in self?.capture(files) }
            return
        }
        let jobId = CaptureJob.newId()
        let origin = instance
        let session = sessions.session(for: origin)
        let store = Captures.store()
        let model = CaptureModel()

        let sheet = UIHostingController(rootView: CaptureHost(
            model: model,
            origin: origin,
            session: session,
            lastNotebook: prefs.lastNotebook,
            onSave: { [weak self] title, notebook, tags in
                guard let self, let intake = model.intake else { return }
                // The sheet can sit open while `checkAge` answers. A Save after a Minor
                // verdict would queue the file for a sign-in the app will not allow.
                if self.prefs.ageBlocked {
                    store?.clear(jobId)
                    self.dismiss(animated: true)
                    return
                }
                if session != nil, !model.signedOut { self.prefs.lastNotebook = notebook }
                AppCaptures.queue?.submit(CaptureJob(
                    id: jobId, origin: origin, intake: intake, title: title, notebook: notebook, tags: tags
                ))
                self.dismiss(animated: true)
            },
            onCancel: { [weak self] in
                store?.clear(jobId)
                self?.dismiss(animated: true)
            }
        ))
        // Cancel or Save, not a swipe: a swipe would leave the copied files behind with
        // nothing to say whether they were wanted.
        sheet.isModalInPresentation = true
        // Over whatever is up (App settings, a Safari sheet) rather than not at all.
        topmost.present(sheet, animated: true)
        captureSheet = sheet
        captureModel = model

        guard let store, let directory = try? store.create(jobId) else {
            model.problem = CaptureModel.noRoom
            return
        }
        Task.detached(priority: .userInitiated) {
            let stager = CaptureStager(directory: directory)
            var intake = CaptureIntake()
            intake.files = files.compactMap { stager.stage(securityScoped: $0) }
            let staged = intake
            await MainActor.run { model.staged(staged) }
        }
    }

    /// A capture's upload was refused for this instance's session, and the queue has
    /// forgotten it. The same ending as the page saying so.
    @objc private func captureSignedOut(_ note: Notification) {
        guard let origin = note.object as? String, normalizeOrigin(origin) == instance, shell != nil else { return }
        dismissForSignOut()
        clearCookies { [weak self] in self?.start() }
    }

    /// Takes down whatever is over the site as the site goes (Safari, App settings, a
    /// preview) unless a capture sheet is among it.
    ///
    /// That sheet is someone partway through filing a file, and it works signed out: its
    /// Save queues the capture for the next sign-in. Dismissing it from here skipped its
    /// Cancel, so the form vanished mid-word and the copied file was left behind for
    /// the sweep. So it stays, over the sign-in screen, until Save or Cancel, and is told
    /// it is signed out now, so it says what Save will do.
    private func dismissForSignOut() {
        if captureSheet?.presentingViewController != nil {
            captureModel?.signedOut = true
            return
        }
        dismiss(animated: false)
    }

    // MARK: - Links and quick actions

    /// A link to the site tapped in another app, a universal link, which iOS hands over
    /// only for the paths the instance's apple-app-site-association gives this app: notes,
    /// the trash, settings.
    ///
    /// Opened at the same place on the instance the app is pointed at, which `linkPath`
    /// finds by host alone, as Android's does. A link to a host the app is not pointed at
    /// now (a debug build moved to a laptop, sent a link to unbent.app) opens in
    /// Safari's sheet: that is a different account's note, and nothing here could show it.
    func follow(_ activity: NSUserActivity) {
        guard activity.activityType == NSUserActivityTypeBrowsingWeb, let url = activity.webpageURL else { return }
        if let path = linkPath(instance: instance, link: url.absoluteString) {
            open(path: path)
            return
        }
        guard case .browser = classify(origin: instance, url: url.absoluteString) else { return }
        onScreen { [weak self] in
            self?.topmost.present(SFSafari.controller(for: url), animated: true)
        }
    }

    /// A quick action from the Home Screen icon; false for one this build does not know.
    func perform(_ item: UIApplicationShortcutItem) -> Bool {
        switch QuickAction(rawValue: item.type) {
        case .newNote:
            // The site's own New button, by address (see `filters` in routes/notes.tsx).
            // Signed out, it waits with any other path for the sign-in to finish.
            open(path: QuickAction.newNotePath)
        case .appSettings:
            onScreen { [weak self] in self?.showSettings() }
        case nil:
            return false
        }
        return true
    }

    /// App settings, asked for from outside the page: over whatever else is up, except a
    /// capture sheet, which is someone partway through filing a file (see
    /// `dismissForSignOut`). A Safari sheet or a preview goes, so settings is what shows.
    private func showSettings() {
        // App settings is a way to another instance, or to a reset, from the blocked
        // screen, which has none on purpose.
        if prefs.ageBlocked { return }
        if captureSheet?.presentingViewController != nil { return }
        if presentedViewController is UIHostingController<AppSettingsScreen> { return }
        if presentedViewController == nil {
            openSettings()
        } else {
            dismiss(animated: false) { [weak self] in self?.openSettings() }
        }
    }

    // MARK: - App settings

    private func openSettings() {
        guard presentedViewController == nil else { return }
        let screen = AppSettingsScreen(
            instance: instance,
            allowedHosts: BuildInfo.appBoundHosts,
            version: BuildInfo.version,
            build: BuildInfo.build,
            onUse: BuildInfo.isDebug ? { [weak self] in self?.use($0) } : nil,
            onReset: BuildInfo.isDebug ? { [weak self] in self?.resetWebData() } : nil,
            onDone: { [weak self] in self?.dismiss(animated: true) }
        )
        present(UIHostingController(rootView: screen), animated: true)
    }

    /// Points the app at another instance and starts it over there.
    ///
    /// The session for the old address stays in the Keychain under that address, so
    /// pointing back finds it again and nobody signs in twice to move between a laptop's
    /// dev server and the real one. The web view's cookies go, because it would otherwise
    /// hold the old site's beside the new; the right session is written into it again
    /// before the next load.
    private func use(_ address: String) {
        dismiss(animated: true)
        clearCookies { [weak self] in
            self?.prefs.instance = address
            self?.start()
        }
    }

    private func resetWebData() {
        dismiss(animated: true)
        WKWebsiteDataStore.default().removeData(
            ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(),
            modifiedSince: .distantPast
        ) { [weak self] in
            self?.start()
        }
    }

    private func clearCookies(then done: @escaping () -> Void = {}) {
        WKWebsiteDataStore.default().removeData(
            ofTypes: [WKWebsiteDataTypeCookies],
            modifiedSince: .distantPast,
            completionHandler: done
        )
    }
}

extension RootViewController: WebShellDelegate {
    /// Back to sign-in, whether the person chose to leave or the server stopped knowing
    /// them. The web view's cookies are cleared too: a stale one there would let the page
    /// keep working for a while on a session the app itself has forgotten.
    func shellDidSignOut(_ shell: WebShellController) {
        guard shell === self.shell else { return }
        // Before the session goes: what the system still holds for this instance's
        // captures carries it, and would be sent with it hours from now.
        AppCaptures.queue?.forget(origin: instance)
        sessions.clear(for: instance)
        dismissForSignOut()
        clearCookies { [weak self] in self?.start() }
    }

    func shellWantsSettings(_ shell: WebShellController) {
        openSettings()
    }
}

/// The Home Screen quick actions, by the type `Info.plist` gives each.
enum QuickAction: String {
    case newNote = "new-note"
    case appSettings = "app-settings"

    /// The address that makes a note, as the list's New button does.
    static let newNotePath = "/notes?new=1"
}
