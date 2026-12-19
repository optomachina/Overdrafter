import XCTest
#if canImport(WebKit)
import WebKit
#endif
@testable import OverDrafter

final class RoutingTests: XCTestCase {
    private let production = AppConfiguration(
        baseURL: URL(string: "https://overdrafter.vercel.app")!,
        allowsInsecureLocalhost: false
    )

    func testWorkspaceURLsUseDestinationAndIOSMarker() {
        XCTAssertEqual(
            production.workspaceURL(for: .parts).absoluteString,
            "https://overdrafter.vercel.app/parts?app=ios"
        )
        XCTAssertEqual(
            production.workspaceURL(for: .quotes).absoluteString,
            "https://overdrafter.vercel.app/quotes?app=ios"
        )
        XCTAssertEqual(
            production.workspaceURL(for: .search).absoluteString,
            "https://overdrafter.vercel.app/search?app=ios"
        )
    }

    @MainActor
    func testCollectionsKeepIndependentDeepLinksAndHistory() {
        let shell = AppShellState(configuration: production)
#if targetEnvironment(simulator) || OVD_COLLECTION_TABS
        XCTAssertEqual(AppDestination.allCases, [.projects, .assemblies, .parts, .quotes, .search])
        XCTAssertEqual(shell.selection, .parts)
        shell.openDeepLink(URL(string: "overdrafter://projects/demo")!)
        XCTAssertEqual(shell.selection, .projects)
        shell.openDeepLink(URL(string: "overdrafter://assemblies/abc?item=child")!)
        XCTAssertEqual(shell.selection, .assemblies)
        XCTAssertEqual(shell.workspaceURL(for: .assemblies).absoluteString,
                       "https://overdrafter.vercel.app/assemblies/abc?item=child&app=ios")
        XCTAssertEqual(shell.workspaceURL(for: .projects).path, "/projects/demo")
        XCTAssertFalse(shell.pageState(for: .projects) === shell.pageState(for: .assemblies))
        shell.openDeepLink(URL(string: "https://supplier.example/projects/demo")!)
        XCTAssertEqual(shell.selection, .assemblies)
#else
        XCTAssertEqual(AppDestination.allCases, [.parts, .quotes, .search])
        shell.openDeepLink(URL(string: "overdrafter://assemblies/abc")!)
        XCTAssertEqual(shell.selection, .parts)
#endif
    }

    func testConfigurationLoaderPrefersAValidSecureEnvironmentOverride() {
        let configuration = AppConfiguration.load(
            environment: [
                "OVERDRAFTER_BASE_URL": "https://preview.overdrafter.example/base"
            ]
        )

        XCTAssertEqual(
            configuration.baseURL.absoluteString,
            "https://preview.overdrafter.example/base"
        )
    }

    func testConfigurationLoaderRejectsUnsafeEnvironmentOverrides() {
        let configuration = AppConfiguration.load(
            environment: [
                "OVERDRAFTER_BASE_URL": "javascript:alert(1)"
            ]
        )

        XCTAssertEqual(configuration.baseURL.scheme, "https")
        XCTAssertNotEqual(configuration.baseURL.scheme, "javascript")
    }

#if DEBUG
    func testConfigurationLoaderAllowsExplicitLocalDebugOrigin() {
        let configuration = AppConfiguration.load(
            environment: [
                "OVERDRAFTER_BASE_URL": "http://localhost:8080"
            ]
        )

        XCTAssertEqual(
            configuration.baseURL.absoluteString,
            "http://localhost:8080"
        )
        XCTAssertTrue(configuration.allowsInsecureLocalhost)
    }
#endif

    @MainActor
    func testWebWorkspaceUserAgentUsesBundleMarketingVersion() {
        let version = Bundle.main.object(
            forInfoDictionaryKey: "CFBundleShortVersionString"
        ) as? String

        let agent = WebWorkspaceSession.shared.makeConfiguration().applicationNameForUserAgent
#if targetEnvironment(simulator) || OVD_COLLECTION_TABS
        XCTAssertEqual(agent, "OverDrafter-iOS/\(version ?? "unknown") OverDrafterCollections/1")
#else
        XCTAssertEqual(agent, "OverDrafter-iOS/\(version ?? "unknown")")
#endif
    }

    func testConfiguredHTTPSHostStaysInsideApp() {
        let policy = NavigationPolicy(configuration: production)

        XCTAssertEqual(
            policy.disposition(for: URL(string: "https://overdrafter.vercel.app/quotes/7K4P9M")!),
            .inApp
        )
    }

    func testExternalHTTPSHostLeavesApp() {
        let policy = NavigationPolicy(configuration: production)

        XCTAssertEqual(
            policy.disposition(for: URL(string: "https://supplier.example/quote/42")!),
            .external
        )
    }

    func testEmbeddedNavigationAllowsSecureThirdPartyFramesButBlocksUnsafeSchemes() {
        let policy = NavigationPolicy(configuration: production)

        XCTAssertTrue(
            policy.allowsEmbeddedNavigation(
                to: URL(string: "https://js.stripe.com/v3/elements-inner-card.html")!
            )
        )
        XCTAssertTrue(
            policy.allowsEmbeddedNavigation(
                to: URL(string: "blob:https://js.stripe.com/4b3887f5-25ff-4b7a-83f0-a9836d17d9b8")!
            )
        )
        XCTAssertFalse(
            policy.allowsEmbeddedNavigation(to: URL(string: "javascript:alert(1)")!)
        )
        XCTAssertFalse(
            policy.allowsEmbeddedNavigation(to: URL(string: "file:///tmp/private")!)
        )
    }

    func testUnsafeSchemesAreBlocked() {
        let policy = NavigationPolicy(configuration: production)

        XCTAssertEqual(
            policy.disposition(for: URL(string: "http://overdrafter.vercel.app/parts")!),
            .blocked
        )
        XCTAssertEqual(
            policy.disposition(for: URL(string: "javascript:alert(1)")!),
            .blocked
        )
        XCTAssertEqual(
            policy.disposition(for: URL(string: "file:///tmp/private")!),
            .blocked
        )
    }

    func testExplicitLocalDebugOriginCanUseHTTP() {
        let local = AppConfiguration(
            baseURL: URL(string: "http://localhost:8080")!,
            allowsInsecureLocalhost: true
        )
        let policy = NavigationPolicy(configuration: local)

        XCTAssertEqual(
            policy.disposition(for: URL(string: "http://localhost:8080/search?app=ios")!),
            .inApp
        )
        XCTAssertEqual(
            policy.disposition(for: URL(string: "http://127.0.0.1:8080/search?app=ios")!),
            .blocked
        )
    }

    func testSearchKeepsEncodedPlusDistinctFromFormSpaces() {
        for source in ["overdrafter://search", "https://overdrafter.vercel.app/search"] {
            let link = URL(string: source + "?q=bracket%2B12+rev+A&app=web&%61pp=old")!
            XCTAssertEqual(
                DeepLinkRouter.target(for: link, configuration: production)?.url.absoluteString,
                "https://overdrafter.vercel.app/search?q=bracket%2B12+rev+A&app=ios"
            )
        }
    }

    func testCustomLinksKeepEncodedIdentifierAndRepeatedItems() {
        for prefix in ["overdrafter://parts", "overdrafter:///parts"] {
            let link = URL(string: prefix + "/part%2F3?item=sensor%2B1&item=T%26G#B%202")!
            let target = DeepLinkRouter.target(for: link, configuration: production)
            XCTAssertEqual(target?.destination, .parts)
            XCTAssertEqual(
                target?.url.absoluteString,
                "https://overdrafter.vercel.app/parts/part%2F3?item=sensor%2B1&item=T%26G&app=ios#B%202"
            )
        }
    }

    func testWorkspaceAndDeepLinkKeepEncodedBaseParameters() {
        let configuration = AppConfiguration(
            baseURL: URL(string: "https://beta.example/base%2Fteam/?team=R%2BD&app=other#old")!,
            allowsInsecureLocalhost: false
        )
        XCTAssertEqual(
            configuration.workspaceURL(for: .quotes).absoluteString,
            "https://beta.example/base%2Fteam/quotes?team=R%2BD&app=ios"
        )
        let link = URL(string: "overdrafter://quotes/demo?part=B%2B1&app=web")!
        XCTAssertEqual(
            DeepLinkRouter.target(for: link, configuration: configuration)?.url.absoluteString,
            "https://beta.example/base%2Fteam/quotes/demo?team=R%2BD&part=B%2B1&app=ios"
        )
    }

#if canImport(WebKit)
    @MainActor
    func testWebKitOpensTheEncodedPartAndRevision() async throws {
        let shell = AppShellState(configuration: AppConfiguration(
            baseURL: try XCTUnwrap(URL(string: "https://workspace.invalid")),
            allowsInsecureLocalhost: false
        ))
        shell.openDeepLink(try XCTUnwrap(URL(string: "overdrafter://parts/part%2F3?rev=A%2B1&app=web")))
        XCTAssertEqual(shell.selection, .parts)

        // Resolve the shell URL in WebKit using an in-memory page with no remote resources.
        let configuration = WebWorkspaceSession.shared.makeConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        let loaded = expectation(for: NSPredicate(format: "title == %@ OR title == %@", "Bracket", "Missing"),
                                 evaluatedWith: view)
        view.loadHTMLString("""
            <script>
              const url = new URL(document.baseURI);
              const [, tab, key, extra] = url.pathname.split('/');
              const revision = url.searchParams.get('rev');
              const records = new Map([['part/3:A+1', 'Bracket']]);
              const match = tab === 'parts' && !extra && url.searchParams.get('app') === 'ios'
                && records.get(decodeURIComponent(key) + ':' + revision);
              document.title = match || 'Missing';
            </script>
            """, baseURL: shell.workspaceURL(for: .parts))
        await fulfillment(of: [loaded], timeout: 15)
        XCTAssertEqual(view.title, "Bracket")
    }
#endif

    func testCustomSchemeRoutesDestinations() {
        XCTAssertEqual(
            DeepLinkRouter.destination(
                for: URL(string: "overdrafter://parts")!,
                configuration: production
            ),
            .parts
        )
        XCTAssertEqual(
            DeepLinkRouter.destination(
                for: URL(string: "overdrafter:///quotes/7K4P9M")!,
                configuration: production
            ),
            .quotes
        )
        XCTAssertEqual(
            DeepLinkRouter.destination(
                for: URL(string: "overdrafter://search")!,
                configuration: production
            ),
            .search
        )
    }

    func testCustomSchemePreservesDetailQueryAndFragment() {
        let target = DeepLinkRouter.target(
            for: URL(string: "overdrafter:///quotes/7K4P9M?source=email#offers")!,
            configuration: production
        )

        XCTAssertEqual(target?.destination, .quotes)
        XCTAssertEqual(
            target?.url.absoluteString,
            "https://overdrafter.vercel.app/quotes/7K4P9M?source=email&app=ios#offers"
        )
    }

    func testConfiguredHTTPSDeepLinkPreservesDetailAndReplacesAppMarker() {
        let target = DeepLinkRouter.target(
            for: URL(
                string: "https://overdrafter.vercel.app/quotes/7K4P9M?source=email&app=web#offers"
            )!,
            configuration: production
        )

        XCTAssertEqual(target?.destination, .quotes)
        XCTAssertEqual(
            target?.url.absoluteString,
            "https://overdrafter.vercel.app/quotes/7K4P9M?source=email&app=ios#offers"
        )
    }

    @MainActor
    func testShellStateNavigatesSelectedWorkspaceToDeepLinkTarget() {
        let state = AppShellState(configuration: production)

        state.openDeepLink(
            URL(string: "overdrafter://search?q=17-4%20PH")!
        )

        XCTAssertEqual(state.selection, .search)
        XCTAssertEqual(
            state.workspaceURL(for: .search).absoluteString,
            "https://overdrafter.vercel.app/search?q=17-4%20PH&app=ios"
        )
    }

    func testConfiguredHTTPSDeepLinksRouteAndForeignHostsDoNot() {
        XCTAssertEqual(
            DeepLinkRouter.destination(
                for: URL(string: "https://overdrafter.vercel.app/quotes/7K4P9M")!,
                configuration: production
            ),
            .quotes
        )
        XCTAssertNil(
            DeepLinkRouter.destination(
                for: URL(string: "https://supplier.example/quotes/7K4P9M")!,
                configuration: production
            )
        )
    }
}
