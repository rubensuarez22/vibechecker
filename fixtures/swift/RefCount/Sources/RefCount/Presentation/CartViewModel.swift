// 3 usos de OrderRepository: miembros estáticos (Presentation usa Data).
final class CartViewModel {
    func refresh() {
        let repo: OrderRepository = OrderRepository.make() // 1 y 2: anotación y receptor estático
        _ = repo
        OrderRepository.shared.fetch() // 3: receptor estático
    }
}
