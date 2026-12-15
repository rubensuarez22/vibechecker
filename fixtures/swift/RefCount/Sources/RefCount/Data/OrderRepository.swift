public final class OrderRepository {
    public static let shared = OrderRepository()
    public init() {}
    public static func make() -> OrderRepository { OrderRepository() }
    public func fetch() {}
}
