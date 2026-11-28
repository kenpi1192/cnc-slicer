import SwiftUI
import AppKit

@main
struct CNCSlicerApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @StateObject private var web = WebController.shared

    var body: some Scene {
        WindowGroup("CNC Slicer") {
            SlicerWebView(controller: web)
                .frame(minWidth: 1000, minHeight: 640)
                .onOpenURL { url in web.open(urls: [url]) }
        }
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("読み込み (DXF / SVG / STL / 3MF)…") { web.command("open") }.keyboardShortcut("o")
                Button("プロジェクトを開く…") { web.command("openProject") }.keyboardShortcut("o", modifiers: [.command, .shift])
                Divider()
                Button("かんたん図形…") { web.command("shape") }.keyboardShortcut("n")
                Button("サンプルを読み込む") { web.command("sample") }
            }
            CommandGroup(replacing: .saveItem) {
                Button("プロジェクトを保存…") { web.command("save") }.keyboardShortcut("s")
                Button(".tap を書き出し…") { web.command("export") }.keyboardShortcut("e")
            }
            CommandMenu("加工") {
                Button("スライス") { web.command("slice") }.keyboardShortcut("r")
                Button("自動配置") { web.command("arrange") }.keyboardShortcut("l")
            }
            CommandGroup(replacing: .help) {
                Button("CNC Slicer の使い方") { web.command("help") }
            }
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func application(_ application: NSApplication, open urls: [URL]) {
        Task { @MainActor in WebController.shared.open(urls: urls) }
    }
}
