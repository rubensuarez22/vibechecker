final class OrderRepository: OrderRepositorying {
    func submit(_ order: Order) async throws -> Bool { true }
}
