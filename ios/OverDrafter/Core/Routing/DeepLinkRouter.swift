import Foundation

struct DeepLinkTarget: Equatable {
    let destination: AppDestination
    let url: URL
}

enum DeepLinkRouter {
    static func target(
        for url: URL,
        configuration: AppConfiguration
    ) -> DeepLinkTarget? {
        let scheme = url.scheme?.lowercased()

        if scheme == "overdrafter" {
            return customSchemeTarget(for: url, configuration: configuration)
        }

        guard
            (scheme == "https" || scheme == "http"),
            configuration.matchesConfiguredOrigin(url),
            let destination = firstDestination(in: url.path)
        else {
            return nil
        }

        return DeepLinkTarget(
            destination: destination,
            url: addingIOSMarker(to: url)
        )
    }

    static func destination(
        for url: URL,
        configuration: AppConfiguration
    ) -> AppDestination? {
        target(for: url, configuration: configuration)?.destination
    }

    private static func customSchemeTarget(
        for url: URL,
        configuration: AppConfiguration
    ) -> DeepLinkTarget? {
        guard let source = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return nil
        }

        // A destination may be the custom URL host or a path component.
        // Only decode the route name. An escaped slash belongs to the ID.
        var route = source.host.flatMap { AppDestination(routeComponent: $0) }
        var path = source.percentEncodedPath.split(separator: "/")[...]
        while route == nil, let component = path.popFirst() {
            route = component.removingPercentEncoding.flatMap { AppDestination(routeComponent: $0) }
        }
        guard
            let destination = route,
            var components = URLComponents(
                url: configuration.workspaceURL(for: destination),
                resolvingAgainstBaseURL: false
            )
        else {
            return nil
        }

        if !path.isEmpty {
            components.percentEncodedPath += "/" + path.joined(separator: "/")
        }
        components.setIOSAppMarker(appendingEncodedItems: source.percentEncodedQueryItems ?? [])
        components.percentEncodedFragment = source.percentEncodedFragment

        guard let targetURL = components.url else {
            return nil
        }

        return DeepLinkTarget(destination: destination, url: targetURL)
    }

    private static func addingIOSMarker(to url: URL) -> URL {
        guard var components = URLComponents(
            url: url,
            resolvingAgainstBaseURL: false
        ) else {
            return url
        }

        components.setIOSAppMarker()
        return components.url ?? url
    }

    private static func firstDestination(in path: String) -> AppDestination? {
        for component in path.split(separator: "/") {
            if let destination = AppDestination(routeComponent: String(component)) {
                return destination
            }
        }

        return nil
    }
}
