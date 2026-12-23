import XCTest
@testable import Orbit

@MainActor
final class PreviewCacheTests: XCTestCase {
    private var directory: URL!

    override func setUp() {
        directory = FileManager.default.temporaryDirectory.appending(path: "previews-\(UUID().uuidString)")
    }

    override func tearDown() { try? FileManager.default.removeItem(at: directory) }

    func testPhotoSeenBeforeOpensWithoutDownloading() async throws {
        let service = SampleFiles()
        let store = FilesStore(service: service)
        try await store.load(nil)
        let photo = store.listing(nil)!.files.first { $0.kind == .image }!
        let first = try await PreviewImageCache(directory: directory).image(for: photo, store: store)
        XCTAssertNotNil(first)

        // Gone from the server, and a fresh cache with an empty memory: only the disk copy can answer.
        try await service.deleteFile(photo.id)
        let again = try await PreviewImageCache(directory: directory).image(for: photo, store: store)
        XCTAssertNotNil(again)
    }

    func testSearchHitInUnopenedProtectedFolderIsNotCached() async throws {
        let store = FilesStore(service: SampleFiles())
        try await store.load(nil)
        try await store.search("contract")
        let hit = store.searchResults!.files.first { $0.filename == "Contract.pdf" }!
        XCTAssertFalse(store.isOpenlyListed(hit))
        XCTAssertTrue(store.isOpenlyListed(store.listing(nil)!.files[0]))
    }
}
