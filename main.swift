// Zen Bible: a borderless WKWebView around index.html.
// The page talks to Swift through one message handler, "native":
//   {op:"fetch", url, method, headers, body} -> {status, body}   (only api.youversion.com, so no CORS)
//   {op:"login", appKey} -> token JSON string                      (OAuth PKCE in the default browser)
import Cocoa
import CryptoKit
import Network
import WebKit

// Register this exact URL as the callback URL for your app key in the YouVersion Platform portal.
// During sign-in the app listens on it (loopback only) to catch the browser's redirect.
let callbackPort: NWEndpoint.Port = 8001
let redirectURI = "http://localhost:8001/callback"
let apiHost = "api.youversion.com"

typealias Reply = (Any?, String?) -> Void

final class App: NSObject, NSApplicationDelegate, WKScriptMessageHandlerWithReply {
    var window: NSWindow!
    var auth: (listener: NWListener, state: String, verifier: String, appKey: String, reply: Reply)?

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
        let appItem = NSMenuItem()
        let editItem = NSMenuItem()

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

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage, replyHandler: @escaping Reply) {
        let b = m.body as? [String: Any] ?? [:]

        switch b["op"] as? String {
        case "fetch": fetch(b, replyHandler)
        case "login": login(b["appKey"] as? String ?? "", replyHandler)
        default: replyHandler(nil, "unknown op")
        }
    }

    func fetch(_ b: [String: Any], _ reply: @escaping Reply) {
        guard let url = URL(string: b["url"] as? String ?? ""), url.scheme == "https", url.host == apiHost else {
            return reply(nil, "blocked url")
        }

        var r = URLRequest(url: url)
        r.httpMethod = b["method"] as? String ?? "GET"
        r.httpBody = (b["body"] as? String)?.data(using: .utf8)

        for (k, v) in b["headers"] as? [String: String] ?? [:] {
            r.setValue(v, forHTTPHeaderField: k)
        }

        if r.value(forHTTPHeaderField: "Authorization") != nil {
            r.cachePolicy = .reloadIgnoringLocalCacheData // account data changes elsewhere: never reuse an old reply
        }

        URLSession.shared.dataTask(with: r) { data, res, err in
            DispatchQueue.main.async {
                if let err {
                    return reply(nil, err.localizedDescription)
                }

                reply(["status": (res as? HTTPURLResponse)?.statusCode ?? 0,
                       "body": String(decoding: data ?? Data(), as: UTF8.self)], nil)
            }
        }.resume()
    }

    // MARK: OAuth (PKCE, public client, no secret)
    //
    // Sign-in runs in the default browser, so passkeys, saved passwords and existing sessions work.
    // A listener on localhost:8001 catches the redirect, then shuts down.

    func login(_ appKey: String, _ reply: @escaping Reply) {
        finish(nil, "sign-in restarted") // drop an abandoned attempt, if any

        let verifier = randomString(32)
        let state = randomString(16)
        let params = NWParameters.tcp

        params.requiredInterfaceType = .loopback // never reachable from the network
        params.allowLocalEndpointReuse = true

        let listener: NWListener

        do {
            listener = try NWListener(using: params, on: callbackPort)
        } catch {
            return reply(nil, "can't listen on localhost:\(callbackPort): \(error)")
        }

        listener.newConnectionHandler = { [weak self] conn in self?.serve(conn) }
        listener.stateUpdateHandler = { [weak self] s in
            if case .failed(let e) = s {
                self?.finish(nil, "can't listen on localhost:\(callbackPort): \(e)")
            }
        }

        listener.start(queue: .main)
        auth = (listener, state, verifier, appKey, reply)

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

        NSWorkspace.shared.open(c.url!)
    }

    // Handles one browser request to localhost:8001.
    func serve(_ conn: NWConnection) {
        conn.start(queue: .main)

        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, _, _ in
            // Request line: "GET /callback?state=…&code=… HTTP/1.1"
            let request = String(decoding: data ?? Data(), as: UTF8.self)
            let target = request.split(separator: " ", maxSplits: 2).dropFirst().first.map(String.init) ?? ""

            guard let self, let a = self.auth,
                  let comps = URLComponents(string: "http://localhost" + target), comps.path == "/callback" else {
                return respond(conn, "404 Not Found", body: page("Not found."))
            }

            let q = Dictionary((comps.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { x, _ in x })

            if let e = q["error"] {
                self.finish(nil, q["error_description"] ?? e)
                return respond(conn, "200 OK", body: page("Sign-in failed. Zen Bible shows the reason."))
            }

            guard q["state"] == a.state else {
                return respond(conn, "400 Bad Request", body: page("This sign-in link is stale. Try again from Zen Bible."))
            }

            guard let code = q["code"] else {
                // First redirect carries only state: send the browser back to YouVersion, which redirects again with the code.
                var hop = URLComponents(string: "https://\(apiHost)/auth/callback")!
                hop.percentEncodedQuery = comps.percentEncodedQuery
                return respond(conn, "302 Found", headers: "Location: \(hop.url!.absoluteString)\r\n", body: "")
            }

            self.exchange(code, verifier: a.verifier, appKey: a.appKey)
            respond(conn, "200 OK", body: page("Signed in. You can close this tab and go back to Zen Bible."))
        }
    }

    func exchange(_ code: String, verifier: String, appKey: String) {
        var form = URLComponents()
        form.queryItems = [
            .init(name: "grant_type", value: "authorization_code"),
            .init(name: "code", value: code),
            .init(name: "redirect_uri", value: redirectURI),
            .init(name: "client_id", value: appKey),
            .init(name: "code_verifier", value: verifier),
        ]

        var r = URLRequest(url: URL(string: "https://\(apiHost)/auth/token")!)
        r.httpMethod = "POST"
        r.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        r.httpBody = form.percentEncodedQuery?.data(using: .utf8)

        URLSession.shared.dataTask(with: r) { data, res, err in
            let body = String(decoding: data ?? Data(), as: UTF8.self)
            let ok = (res as? HTTPURLResponse)?.statusCode == 200

            DispatchQueue.main.async {
                NSApp.activate(ignoringOtherApps: true)
                self.finish(ok ? body : nil, ok ? nil : "token exchange failed: \(err?.localizedDescription ?? body)")
            }
        }.resume()
    }

    func finish(_ token: String?, _ error: String?) {
        guard let a = auth else { return }

        auth = nil
        a.listener.cancel()
        a.reply(token, error)
    }
}

func respond(_ conn: NWConnection, _ status: String, headers: String = "", body: String) {
    let head = "HTTP/1.1 \(status)\r\n\(headers)Content-Type: text/html; charset=utf-8\r\n"
        + "Content-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n"

    conn.send(content: Data((head + body).utf8), completion: .contentProcessed { _ in conn.cancel() })
}

// Only ever called with fixed strings, so no escaping needed.
func page(_ message: String) -> String {
    "<!doctype html><meta charset=utf-8><title>Zen Bible</title>"
        + "<body style=\"font:16px -apple-system,sans-serif;display:grid;place-items:center;height:90vh;color:#777\">\(message)"
}

func base64url(_ d: Data) -> String {
    d.base64EncodedString()
        .replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
}

func randomString(_ bytes: Int) -> String {
    var b = [UInt8](repeating: 0, count: bytes)

    let status = SecRandomCopyBytes(kSecRandomDefault, bytes, &b)
    precondition(status == errSecSuccess, "SecRandomCopyBytes failed: \(status)")

    return base64url(Data(b))
}

let app = NSApplication.shared
let delegate = App()

app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
