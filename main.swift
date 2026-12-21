// Zen Bible: a borderless WKWebView around index.html.
// The page talks to Swift through one message handler, "native":
//   {op:"fetch", url, method, headers, body} -> {status, body}   (only api.youversion.com, so no CORS)
//   {op:"login", appKey} -> token JSON string                      (OAuth PKCE in a sign-in window)
import Cocoa
import CryptoKit
import WebKit

// Register this exact URL as the callback URL for your app key in the YouVersion Platform portal.
// Nothing listens on it: the sign-in window catches the redirect before it loads.
let redirectURI = "http://localhost:8001/callback"
let apiHost = "api.youversion.com"

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
    var window: NSWindow!
    var auth: (window: NSWindow, state: String, verifier: String, appKey: String, reply: (Any?, String?) -> Void)?

    func applicationDidFinishLaunching(_ n: Notification) {
        buildMenu()
        let config = WKWebViewConfiguration()
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "native")
        let web = WKWebView(frame: .zero, configuration: config)
        web.setValue(false, forKey: "drawsBackground") // window colour shows through, no white flash
        web.isInspectable = true

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 760, height: 900),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.backgroundColor = NSColor(name: nil) { a in // matches --bg in index.html
            a.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
                ? NSColor(srgbRed: 0.082, green: 0.078, blue: 0.075, alpha: 1)
                : NSColor(srgbRed: 0.965, green: 0.953, blue: 0.925, alpha: 1)
        }
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("main")

        let dir = Bundle.main.resourceURL!
        web.loadFileURL(dir.appendingPathComponent("index.html"), allowingReadAccessTo: dir)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }

    // Without a menu, ⌘Q and ⌘V (pasting the app key) do nothing.
    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(), editItem = NSMenuItem()
        main.addItem(appItem)
        main.addItem(editItem)
        appItem.submenu = NSMenu()
        appItem.submenu!.addItem(withTitle: "Quit Zen Bible", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        NSApp.mainMenu = main
    }

    // MARK: bridge

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let b = m.body as? [String: Any] ?? [:]
        switch b["op"] as? String {
        case "fetch": fetch(b, replyHandler)
        case "login": login(b["appKey"] as? String ?? "", replyHandler)
        default: replyHandler(nil, "unknown op")
        }
    }

    func fetch(_ b: [String: Any], _ reply: @escaping (Any?, String?) -> Void) {
        guard let url = URL(string: b["url"] as? String ?? ""), url.scheme == "https", url.host == apiHost else {
            return reply(nil, "blocked url")
        }
        var r = URLRequest(url: url)
        r.httpMethod = b["method"] as? String ?? "GET"
        for (k, v) in b["headers"] as? [String: String] ?? [:] { r.setValue(v, forHTTPHeaderField: k) }
        r.httpBody = (b["body"] as? String)?.data(using: .utf8)
        URLSession.shared.dataTask(with: r) { data, res, err in
            DispatchQueue.main.async {
                if let err { return reply(nil, err.localizedDescription) }
                reply(["status": (res as? HTTPURLResponse)?.statusCode ?? 0,
                       "body": String(decoding: data ?? Data(), as: UTF8.self)], nil)
            }
        }.resume()
    }

    // MARK: OAuth (PKCE, public client, no secret)

    func login(_ appKey: String, _ reply: @escaping (Any?, String?) -> Void) {
        if let a = auth { a.window.makeKeyAndOrderFront(nil); return reply(nil, "sign-in already open") }
        let verifier = randomString(32), state = randomString(16)
        var c = URLComponents(string: "https://\(apiHost)/auth/authorize")!
        c.queryItems = [
            .init(name: "response_type", value: "code"),
            .init(name: "client_id", value: appKey),
            .init(name: "redirect_uri", value: redirectURI),
            .init(name: "scope", value: "openid read_notes write_notes"),
            .init(name: "requested_permissions[]", value: "highlights"),
            .init(name: "nonce", value: randomString(16)),
            .init(name: "state", value: state),
            .init(name: "code_challenge", value: base64url(Data(SHA256.hash(data: Data(verifier.utf8))))),
            .init(name: "code_challenge_method", value: "S256"),
        ]

        let web = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        web.navigationDelegate = self
        web.uiDelegate = self
        // Google refuses sign-in inside an embedded web view unless it looks like Safari.
        web.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 720),
                         styleMask: [.titled, .closable], backing: .buffered, defer: false)
        w.title = "Sign in to YouVersion"
        w.contentView = web
        w.isReleasedWhenClosed = false
        w.delegate = self
        w.center()
        auth = (w, state, verifier, appKey, reply)
        web.load(URLRequest(url: c.url!))
        w.makeKeyAndOrderFront(nil)
    }

    func finish(_ token: String?, _ error: String?) {
        guard let a = auth else { return }
        auth = nil
        a.window.delegate = nil
        a.window.close()
        a.reply(token, error)
    }

    func windowWillClose(_ n: Notification) { finish(nil, "sign-in cancelled") }

    // Sign-in popups (e.g. Apple) open in the same view.
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        w.load(a.request)
        return nil
    }

    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = a.request.url, url.absoluteString.hasPrefix(redirectURI),
              let comps = URLComponents(url: url, resolvingAgainstBaseURL: false), let a = auth else {
            return decisionHandler(.allow)
        }
        decisionHandler(.cancel)
        let q = Dictionary((comps.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { x, _ in x })
        if let e = q["error"] { return finish(nil, q["error_description"] ?? e) }
        guard q["state"] == a.state else { return finish(nil, "sign-in state mismatch") }
        guard let code = q["code"] else {
            // First redirect carries only state: hand it back to YouVersion, which redirects again with the code.
            var cb = URLComponents(string: "https://\(apiHost)/auth/callback")!
            cb.percentEncodedQuery = comps.percentEncodedQuery
            w.load(URLRequest(url: cb.url!))
            return
        }

        var form = URLComponents()
        form.queryItems = [
            .init(name: "grant_type", value: "authorization_code"),
            .init(name: "code", value: code),
            .init(name: "redirect_uri", value: redirectURI),
            .init(name: "client_id", value: a.appKey),
            .init(name: "code_verifier", value: a.verifier),
        ]
        var r = URLRequest(url: URL(string: "https://\(apiHost)/auth/token")!)
        r.httpMethod = "POST"
        r.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        r.httpBody = form.percentEncodedQuery?.data(using: .utf8)
        URLSession.shared.dataTask(with: r) { data, res, err in
            let body = String(decoding: data ?? Data(), as: UTF8.self)
            let ok = (res as? HTTPURLResponse)?.statusCode == 200
            DispatchQueue.main.async { self.finish(ok ? body : nil, ok ? nil : "token exchange failed: \(err?.localizedDescription ?? body)") }
        }.resume()
    }
}

func base64url(_ d: Data) -> String {
    d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}

func randomString(_ bytes: Int) -> String {
    var b = [UInt8](repeating: 0, count: bytes)
    _ = SecRandomCopyBytes(kSecRandomDefault, bytes, &b)
    return base64url(Data(b))
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
