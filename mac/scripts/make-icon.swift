// アプリアイコン (1024px PNG) を描く: swift make-icon.swift out.png
import AppKit
let size: CGFloat = 1024
let img = NSImage(size: NSSize(width: size, height: size))
img.lockFocus()
let rect = NSRect(x: 80, y: 80, width: size - 160, height: size - 160)
let bg = NSBezierPath(roundedRect: rect, xRadius: 180, yRadius: 180)
NSGradient(colors: [NSColor(calibratedRed: 0.10, green: 0.12, blue: 0.14, alpha: 1), NSColor(calibratedRed: 0.17, green: 0.20, blue: 0.23, alpha: 1)])!.draw(in: bg, angle: 90)
// 板
let plate = NSBezierPath(roundedRect: NSRect(x: 210, y: 250, width: 604, height: 360), xRadius: 40, yRadius: 40)
NSColor(calibratedRed: 0.0, green: 0.65, blue: 0.56, alpha: 1).setFill(); plate.fill()
NSColor(calibratedWhite: 0.12, alpha: 1).setFill()
for (x, y) in [(280, 320), (744, 320), (744, 540), (280, 540)] { NSBezierPath(ovalIn: NSRect(x: x - 26, y: y - 26, width: 52, height: 52)).fill() }
NSBezierPath(ovalIn: NSRect(x: 452, y: 370, width: 120, height: 120)).fill()
// エンドミル
let shank = NSBezierPath(roundedRect: NSRect(x: 600, y: 600, width: 90, height: 300), xRadius: 14, yRadius: 14)
NSColor(calibratedWhite: 0.78, alpha: 1).setFill(); shank.fill()
let flute = NSBezierPath(rect: NSRect(x: 610, y: 470, width: 70, height: 150))
NSColor(calibratedRed: 1.0, green: 0.79, blue: 0.16, alpha: 1).setFill(); flute.fill()
img.unlockFocus()
let rep = NSBitmapImageRep(data: img.tiffRepresentation!)!
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
