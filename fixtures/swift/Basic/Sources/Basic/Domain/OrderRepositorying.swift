protocol OrderRepositorying {
    func submit(_ order: Order) async throws -> Bool
}
