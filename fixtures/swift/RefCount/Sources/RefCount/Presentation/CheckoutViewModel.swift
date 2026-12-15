// 7 usos de OrderRepository en este archivo (Presentation usa Data).
final class CheckoutViewModel {
    private let repo: OrderRepository // 1: tipo de propiedad

    init(repo: OrderRepository) { // 2: parámetro del init
        self.repo = repo // asignación: no nombra el tipo
    }

    func load() {
        let local: OrderRepository = repo // 3: tipo de variable local
        _ = local
    }

    func current() -> OrderRepository { repo } // 4: tipo de retorno

    func all() -> Array<OrderRepository> { [repo] } // 5: argumento genérico

    func pair(_ a: OrderRepository, _ b: OrderRepository) {} // 6 y 7: dos usos en una línea
}
