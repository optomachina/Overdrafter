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

    private let appScheme = "overdrafter"
    private var fixtureOrigin: String {
        var origin = URLComponents()
        origin.scheme = "https"
        origin.host = "workspace.invalid"
        return origin.string!
    }

    func testSearchKeepsEncodedPlusDistinctFromFormSpaces() {
        let web = production.baseURL.absoluteString
        for source in ["\(appScheme)://search", "\(web)/search"] {
            let link = URL(string: source + "?q=bracket%2B12+rev+A&app=web&%61pp=old")!
            XCTAssertEqual(
                DeepLinkRouter.target(for: link, configuration: production)?.url.absoluteString,
                "\(web)/search?q=bracket%2B12+rev+A&app=ios"
            )
        }
    }

    func testCustomLinksKeepEncodedIdentifierAndRepeatedItems() {
        for prefix in ["\(appScheme)://parts", "\(appScheme):///parts"] {
            let link = URL(string: prefix + "/part%2F3?item=sensor%2B1&item=T%26G#B%202")!
            let target = DeepLinkRouter.target(for: link, configuration: production)
            XCTAssertEqual(target?.destination, .parts)
            XCTAssertEqual(
                target?.url.absoluteString,
                "\(production.baseURL.absoluteString)/parts/part%2F3?item=sensor%2B1&item=T%26G&app=ios#B%202"
            )
        }
    }

    func testWorkspaceAndDeepLinkKeepEncodedBaseParameters() {
        let configuration = AppConfiguration(
            baseURL: URL(string: "\(fixtureOrigin)/base%2Fteam/?team=R%2BD&app=other#old")!,
            allowsInsecureLocalhost: false
        )
        XCTAssertEqual(
            configuration.workspaceURL(for: .quotes).absoluteString,
            "\(fixtureOrigin)/base%2Fteam/quotes?team=R%2BD&app=ios"
        )
        let link = URL(string: "\(appScheme)://quotes/demo?part=B%2B1&app=web")!
        XCTAssertEqual(
            DeepLinkRouter.target(for: link, configuration: configuration)?.url.absoluteString,
            "\(fixtureOrigin)/base%2Fteam/quotes/demo?team=R%2BD&part=B%2B1&app=ios"
        )
    }

#if canImport(WebKit)
    @MainActor
    private final class FixtureNavigation: NSObject, WKNavigationDelegate {
        private let expectedURL: URL
        private var started = false

        init(expectedURL: URL) {
            self.expectedURL = expectedURL
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            // Only the initial in-memory document may load. Reject frames and further navigation.
            guard !started, action.targetFrame?.isMainFrame == true,
                  let url = action.request.url,
                  url == expectedURL || url.absoluteString == "about:blank" else { return .cancel }
            started = true
            return .allow
        }
    }

    func testSimultaneousExportsKeepTheSTEPNameAndSeparateBytes() throws {
        let name = "Bracket + Rev B.step"
        let first = try WorkspaceDownload(suggestedFilename: name)
        defer { first.discard() }
        let second = try WorkspaceDownload(suggestedFilename: name)
        defer { second.discard() }

        XCTAssertEqual(first.url.lastPathComponent, name)
        XCTAssertEqual(second.url.lastPathComponent, name)
        let firstDirectory = first.url.deletingLastPathComponent()
        let secondDirectory = second.url.deletingLastPathComponent()
        XCTAssertNotEqual(firstDirectory, secondDirectory)
        let original = Data("ISO-10303-21;\n/* first */\nEND-ISO-10303-21;".utf8)
        let replacement = Data("ISO-10303-21;\n/* second */\nEND-ISO-10303-21;".utf8)
        try original.write(to: first.url, options: .withoutOverwriting)
        try replacement.write(to: second.url, options: .withoutOverwriting)
        XCTAssertEqual(try Data(contentsOf: first.url), original)
        first.discard()
        first.discard()
        XCTAssertFalse(FileManager.default.fileExists(atPath: firstDirectory.path))
        XCTAssertEqual(try Data(contentsOf: second.url), replacement)
        second.discard()
        XCTAssertFalse(FileManager.default.fileExists(atPath: secondDirectory.path))
    }

    func testDownloadNamesCannotEscapeTheOwnedDirectory() throws {
        for name in ["", ".", "..", "../outside/part.step", "a\\b.step", "a\u{0}b.step"] {
            let item = try WorkspaceDownload(suggestedFilename: name)
            defer { item.discard() }
            let directory = item.url.standardizedFileURL.deletingLastPathComponent()
            XCTAssertEqual(directory.deletingLastPathComponent().standardizedFileURL.path,
                           FileManager.default.temporaryDirectory.standardizedFileURL.path)
            XCTAssertTrue(directory.lastPathComponent.hasPrefix("OverDrafter-"))
            XCTAssertFalse(item.url.lastPathComponent.contains("\\"))
            XCTAssertFalse(item.url.lastPathComponent.contains("\u{0}"))
            try Data("test".utf8).write(to: item.url, options: .withoutOverwriting)
        }
    }

    @MainActor
    func testIndependentWorkspacesObserveSharedStorageChanges() async throws {
        // A fresh test origin on the real app data store. Never use a session key.
        var origin = try XCTUnwrap(URLComponents(string: fixtureOrigin))
        origin.host = "\(UUID().uuidString.lowercased()).workspace.invalid"
        let shell = AppShellState(configuration: AppConfiguration(
            baseURL: try XCTUnwrap(origin.url), allowsInsecureLocalhost: false
        ))
        let first = shell.workspaceURL(for: .parts)
        let second = shell.workspaceURL(for: .quotes)
        XCTAssertNotEqual(first.path, second.path)
        let writerDelegate = FixtureNavigation(expectedURL: first)
        let readerDelegate = FixtureNavigation(expectedURL: second)
        let session = WebWorkspaceSession.shared
        let writer = WKWebView(frame: .zero, configuration: session.makeConfiguration())
        let reader = WKWebView(frame: .zero, configuration: session.makeConfiguration())
        XCTAssertTrue(writer.configuration.websiteDataStore === reader.configuration.websiteDataStore)
        writer.navigationDelegate = writerDelegate
        reader.navigationDelegate = readerDelegate
        defer {
            writer.stopLoading()
            reader.stopLoading()
            XCTAssertTrue(writer.navigationDelegate === writerDelegate)
            XCTAssertTrue(reader.navigationDelegate === readerDelegate)
        }

        let document = """
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'">
            <script>
              const key = 'ovd-test-workspace';
              const read = () => localStorage.getItem(key) ?? 'empty';
              window.addEventListener('storage', event => {
                if (event.key === key) document.title = read();
              });
              document.title = read();
            </script>
            """
        let ready = NSPredicate(format: "title == %@", "empty")
        let writerLoaded = expectation(for: ready, evaluatedWith: writer)
        let readerLoaded = expectation(for: ready, evaluatedWith: reader)
        writer.loadHTMLString(document, baseURL: first)
        reader.loadHTMLString(document, baseURL: second)
        await fulfillment(of: [writerLoaded, readerLoaded], timeout: 15)
        for value in ["first", "empty", "second", "empty"] {
            let observed = expectation(for: NSPredicate(format: "title == %@", value), evaluatedWith: reader)
            let script = value == "empty" ? "localStorage.removeItem(key)" : "localStorage.setItem(key, '\(value)')"
            _ = try await writer.evaluateJavaScript(script + "; true")
            await fulfillment(of: [observed], timeout: 5)
            XCTAssertEqual(reader.title, value)
        }
    }

    @MainActor
    func testWebKitOpensTheEncodedPartAndRevision() async throws {
        let shell = AppShellState(configuration: AppConfiguration(
            baseURL: try XCTUnwrap(URL(string: fixtureOrigin)),
            allowsInsecureLocalhost: false
        ))
        shell.openDeepLink(try XCTUnwrap(URL(string: "\(appScheme)://parts/part%2F3?rev=A%2B1&app=web")))
        XCTAssertEqual(shell.selection, .parts)

        // Resolve the shell URL in WebKit using an in-memory page with no remote resources.
        let configuration = WebWorkspaceSession.shared.makeConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let pageURL = shell.workspaceURL(for: .parts)
        let navigation = FixtureNavigation(expectedURL: pageURL)
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = navigation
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
            """, baseURL: pageURL)
        await fulfillment(of: [loaded], timeout: 15)
        XCTAssertEqual(view.title, "Bracket")
        XCTAssertTrue(view.navigationDelegate === navigation)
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
