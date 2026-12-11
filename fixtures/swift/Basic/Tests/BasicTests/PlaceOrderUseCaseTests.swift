import XCTest
@testable import Basic

final class PlaceOrderUseCaseTests: XCTestCase {
    func testEmpty() async throws {
        let sut = PlaceOrderUseCase(repository: OrderRepository())
        let ok = try await sut.execute(items: [])
        XCTAssertFalse(ok)
    }
}
