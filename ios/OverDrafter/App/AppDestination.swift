import Foundation

enum AppDestination: String, CaseIterable, Hashable, Identifiable {
    // Exercise the beta tabs on Simulator. Device builds opt in with OVD_COLLECTION_TABS.
#if targetEnvironment(simulator) || OVD_COLLECTION_TABS
    case projects
    case assemblies
#endif
    case parts
    case quotes
    case search

    var id: Self { self }

    var title: String {
        switch self {
#if targetEnvironment(simulator) || OVD_COLLECTION_TABS
        case .projects:
            return "Projects"
        case .assemblies:
            return "Assemblies"
#endif
        case .parts:
            return "Parts"
        case .quotes:
            return "Quotes"
        case .search:
            return "Search"
        }
    }

    var systemImage: String {
        switch self {
#if targetEnvironment(simulator) || OVD_COLLECTION_TABS
        case .projects:
            return "folder"
        case .assemblies:
            return "shippingbox"
#endif
        case .parts:
            return "cube"
        case .quotes:
            return "list.clipboard"
        case .search:
            return "magnifyingglass"
        }
    }

    var routePath: String {
        "/\(rawValue)"
    }

    init?(routeComponent: String) {
        self.init(rawValue: routeComponent.lowercased())
    }
}
