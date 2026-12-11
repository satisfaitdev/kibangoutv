import Cocoa
import WebKit

class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    private let homeURL = URL(string: "https://kibangoutv.online")!
    private let trustedHosts: Set<String> = [
        "kibangoutv.online",
        "www.kibangoutv.online",
        "accounts.google.com",
        "accounts.youtube.com",
        "saspay.me"
    ]

    private func isTrustedHost(_ host: String?) -> Bool {
        guard let h = host?.lowercased() else { return false }
        if trustedHosts.contains(h) { return true }
        return h.hasSuffix(".kibangoutv.online") || h.hasSuffix(".saspay.me")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let frame = NSRect(x: 0, y: 0, width: 1280, height: 800)
        window = NSWindow(
            contentRect: frame,
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = "KibangouTV"
        window.center()
        window.backgroundColor = NSColor(red: 0.055, green: 0.075, blue: 0.094, alpha: 1.0)
        window.collectionBehavior = [.fullScreenPrimary]

        let config = WKWebViewConfiguration()
        config.allowsAirPlayForMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []

        webView = WKWebView(frame: frame, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        webView.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"

        window.contentView = webView
        window.makeKeyAndOrderFront(nil)
        webView.load(URLRequest(url: homeURL))
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        let scheme = (url.scheme ?? "").lowercased()
        if scheme == "https" || scheme == "http" {
            if isTrustedHost(url.host) || navigationAction.navigationType != .linkActivated {
                decisionHandler(.allow)
                return
            }
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let offlineHTML = """
        <!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><style>
        body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#0E1318;color:#fff;font-family:-apple-system,sans-serif;text-align:center;padding:24px;}
        h2{margin:0 0 8px;}p{color:#94A3B8;max-width:420px;margin:0 0 20px;}
        button{background:#E50914;color:#fff;border:0;padding:12px 24px;border-radius:10px;font-weight:700;cursor:pointer;}
        </style></head><body><h2>Connexion interrompue</h2><p>Impossible de joindre kibangoutv.online. Vérifiez votre accès internet.</p><button onclick="location.href='https://kibangoutv.online'">Réessayer</button></body></html>
        """
        webView.loadHTMLString(offlineHTML, baseURL: nil)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.activate(ignoringOtherApps: true)
app.run()
