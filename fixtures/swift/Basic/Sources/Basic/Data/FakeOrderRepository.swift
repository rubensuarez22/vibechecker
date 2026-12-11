#if DEBUG
final class FakeOrderRepository: OrderRepositorying {
    func submit(_ order: Order) async throws -> Bool { false }
}
#endif
