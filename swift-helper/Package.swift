// swift-tools-version:5.10
import PackageDescription

// indexstore-db is pinned to the tag matching the installed toolchain:
// Swift 6.4.0 (swiftlang-6.4.0.34.1) -> tag swift-6.4.0-RELEASE.
// SwiftPM's `exact:` only accepts semantic versions, so the tag is pinned by
// its commit (swift-6.4.0-RELEASE == 64aa0b26913249c4e7c21d351a215fba02702003).
let package = Package(
    name: "vibechecker-swift-index",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "vibechecker-swift-index", targets: ["vibechecker-swift-index"]),
    ],
    dependencies: [
        .package(url: "https://github.com/swiftlang/indexstore-db", revision: "64aa0b26913249c4e7c21d351a215fba02702003"),
    ],
    targets: [
        .executableTarget(
            name: "vibechecker-swift-index",
            dependencies: [.product(name: "IndexStoreDB", package: "indexstore-db")]
        ),
        .testTarget(
            name: "IndexDumpTests",
            dependencies: ["vibechecker-swift-index"]
        ),
    ]
)
