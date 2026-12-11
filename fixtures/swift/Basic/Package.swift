// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "Basic",
    platforms: [.macOS(.v13)],
    targets: [
        .target(name: "Basic"),
        .testTarget(name: "BasicTests", dependencies: ["Basic"]),
    ]
)
