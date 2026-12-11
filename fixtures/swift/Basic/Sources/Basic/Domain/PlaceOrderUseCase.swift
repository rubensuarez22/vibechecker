struct PlaceOrderUseCase {
    let repository: any OrderRepositorying

    func execute(items: [String]) async throws -> Bool {
        let order = Order(items: items)
        if items.isEmpty { return false }
        return try await repository.submit(order)
    }
}
