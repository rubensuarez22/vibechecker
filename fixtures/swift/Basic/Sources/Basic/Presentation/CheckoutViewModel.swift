final class CheckoutViewModel {
    let useCase: PlaceOrderUseCase
    let backdoor = OrderRepository()
    let caches: [Cache] = []

    init(useCase: PlaceOrderUseCase) {
        self.useCase = useCase
    }

    func confirm() async {
        _ = try? await useCase.execute(items: ["a"])
    }

    func warm() {
        caches.forEach { $0.load() }
    }
}
