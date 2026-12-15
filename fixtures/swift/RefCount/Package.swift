// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "RefCount",
    platforms: [.macOS(.v13)],
    targets: [
        .target(name: "RefCount"),
    ]
)
