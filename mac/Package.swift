// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "CNCSlicer",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(name: "CNCSlicer", path: "Sources/CNCSlicer")
    ]
)
