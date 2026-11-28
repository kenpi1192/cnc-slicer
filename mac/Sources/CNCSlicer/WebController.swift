import SwiftUI
import WebKit
import AppKit
import UniformTypeIdentifiers

/// スライサー本体 (HTML/JS エンジン) を表示し、ファイル入出力をネイティブで行う
@MainActor
final class WebController: NSObject, ObservableObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    static let shared = WebController()

    let webView: WKWebView
    private var loaded = false
    private var pendingOpen: [URL] = []

    override init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        config.userContentController.add(WeakHandler(self), name: "native")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        if let url = Bundle.main.url(forResource: "CNCSlicer", withExtension: "html") ?? WebController.devHTML() {
            webView.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        } else {
            webView.loadHTMLString("<h2 style='font-family:sans-serif'>CNCSlicer.html が見つかりません。npm run build を実行してください。</h2>", baseURL: nil)
        }
    }

    /// `swift run` で開発するとき用: リポジトリの dist/ を探す
    private static func devHTML() -> URL? {
        var dir = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        for _ in 0..<4 {
            let u = dir.appendingPathComponent("dist/CNCSlicer.html")
            if FileManager.default.fileExists(atPath: u.path) { return u }
            dir.deleteLastPathComponent()
        }
        return nil
    }

    // MARK: Swift → JS
    func command(_ name: String) {
        webView.evaluateJavaScript("window.cncNative && window.cncNative.command('\(name)')")
    }

    func open(urls: [URL]) {
        guard loaded else { pendingOpen += urls; return }
        var items: [[String: String]] = []
        for url in urls {
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else { continue }
            items.append(["name": url.lastPathComponent, "base64": data.base64EncodedString()])
        }
        guard !items.isEmpty,
              let json = try? JSONSerialization.data(withJSONObject: items),
              let s = String(data: json, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.cncNative.openFiles(\(s))")
        for u in urls { NSDocumentController.shared.noteNewRecentDocumentURL(u) }
    }

    private func toast(_ msg: String) {
        let esc = msg.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'")
        webView.evaluateJavaScript("window.cncNative && window.cncNative.saved('\(esc)')")
    }

    // MARK: JS → Swift
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "saveTap":
            let files = (body["files"] as? [[String: String]]) ?? []
            saveTap(files)
        case "saveProject":
            if let name = body["name"] as? String, let text = body["text"] as? String {
                saveSingle(name: name, text: text, type: UTType(filenameExtension: "cncproj") ?? .json, title: "プロジェクトを保存")
            }
        default: break
        }
    }

    private func saveTap(_ files: [[String: String]]) {
        guard !files.isEmpty else { return }
        if files.count == 1, let f = files.first, let name = f["name"], let text = f["text"] {
            saveSingle(name: name, text: text, type: UTType(filenameExtension: "tap") ?? .plainText, title: ".tap を書き出し")
            return
        }
        // 工具ごとの複数ファイル → フォルダを選んでまとめて保存
        let panel = NSOpenPanel()
        panel.title = "\(files.count) 個の .tap を保存するフォルダを選択"
        panel.prompt = "ここに保存"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let dir = panel.url else { return }
        var written: [String] = []
        for f in files {
            guard let name = f["name"], let text = f["text"] else { continue }
            do {
                try text.write(to: dir.appendingPathComponent(name), atomically: true, encoding: .ascii)
                written.append(name)
            } catch {
                alert("\(name) を保存できませんでした: \(error.localizedDescription)")
            }
        }
        if !written.isEmpty { toast("\(written.joined(separator: ", ")) を保存しました") }
    }

    private func saveSingle(name: String, text: String, type: UTType, title: String) {
        let panel = NSSavePanel()
        panel.title = title
        panel.nameFieldStringValue = name
        panel.allowedContentTypes = [type]
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            // G コードは ASCII のみ (Mach3 向け)
            let enc: String.Encoding = url.pathExtension.lowercased() == "tap" ? .ascii : .utf8
            try text.write(to: url, atomically: true, encoding: enc)
            toast("\(url.lastPathComponent) を保存しました")
        } catch {
            alert("保存できませんでした: \(error.localizedDescription)")
        }
    }

    private func alert(_ text: String) {
        let a = NSAlert()
        a.messageText = text
        a.runModal()
    }

    // MARK: WKNavigationDelegate
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        if !pendingOpen.isEmpty { let u = pendingOpen; pendingOpen = []; open(urls: u) }
    }

    // MARK: WKUIDelegate (<input type=file>, alert/confirm/prompt)
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.allowedContentTypes = ["dxf", "svg", "stl", "3mf", "cncproj", "json"].compactMap { UTType(filenameExtension: $0) }
        panel.begin { r in completionHandler(r == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        alert(message); completionHandler()
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert()
        a.messageText = message
        a.addButton(withTitle: "OK")
        a.addButton(withTitle: "キャンセル")
        completionHandler(a.runModal() == .alertFirstButtonReturn)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = NSAlert()
        a.messageText = prompt
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
        field.stringValue = defaultText ?? ""
        a.accessoryView = field
        a.addButton(withTitle: "OK")
        a.addButton(withTitle: "キャンセル")
        a.window.initialFirstResponder = field
        completionHandler(a.runModal() == .alertFirstButtonReturn ? field.stringValue : nil)
    }
}

/// WKUserContentController が強参照するので循環参照を避ける
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: (any WKScriptMessageHandler)?
    init(_ t: any WKScriptMessageHandler) { target = t }
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(ucc, didReceive: message)
    }
}

struct SlicerWebView: NSViewRepresentable {
    @ObservedObject var controller: WebController
    func makeNSView(context: Context) -> WKWebView { controller.webView }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}
