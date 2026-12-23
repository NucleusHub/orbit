import XCTest
@testable import Orbit

@MainActor
final class FilesStoreTests: XCTestCase {
    private func work(_ store: FilesStore) async throws -> OrbitFolder {
        try await store.load(nil)
        return store.listing(nil)!.folders.first { $0.name == "Work" }!
    }

    func testWrongFolderPasswordKeepsPromptWithError() async throws {
        let store = FilesStore(service: SampleFiles())
        let work = try await work(store)
        do {
            try await store.load(work.id)
            XCTFail("opened a protected folder")
        } catch {
            XCTAssertEqual(error as? OrbitError, .folderLocked)
        }
        do {
            try await store.open(folderID: work.id, password: "nope")
            XCTFail("wrong password accepted")
        } catch {
            XCTAssertEqual(error as? OrbitError, .wrongPassword)
        }
        XCTAssertNil(store.listing(work.id))
        XCTAssertTrue(store.needsVerification(.folder(work)))
        try await store.open(folderID: work.id, password: "orbit")
        XCTAssertEqual(store.listing(work.id)?.files.count, 2)
        XCTAssertFalse(store.needsVerification(.folder(work)))
        // Later loads reuse the remembered password, like the web's sessionStorage.
        try await store.load(work.id)
    }

    func testForbiddenRawFallsBackToUnlock() async throws {
        let service = SampleFiles()
        let store = FilesStore(service: service)
        try await store.load(nil)
        let hit = store.listing(nil)!.files.first { $0.filename == "Notes.md" }!
        XCTAssertNotNil(store.resolvedURL(for: hit))
        // Locked from another device after this one listed it.
        _ = try await service.setFilePassword(hit.id, "orbit")
        do {
            _ = try await store.data(for: hit)
            XCTFail("read a locked file")
        } catch {
            XCTAssertEqual(error as? OrbitError, .forbidden)
        }
        XCTAssertNil(store.resolvedURL(for: hit), "a forbidden file goes through the unlock prompt")
        try await store.unlock(hit, password: "orbit")
        XCTAssertTrue(store.resolvedURL(for: hit)!.contains("?t="))
        let data = try await store.data(for: hit)
        XCTAssertFalse(data.isEmpty)
    }

    func testSyncNowReloadsLoadedListings() async throws {
        let service = SampleFiles()
        let store = FilesStore(service: service)
        try await store.load(nil)
        let before = store.listing(nil)!.folders.count
        _ = try await service.createFolder(name: "From another device", parentID: nil)
        XCTAssertEqual(store.listing(nil)!.folders.count, before)
        await store.syncNow()
        XCTAssertEqual(store.listing(nil)!.folders.count, before + 1)
        XCTAssertNotNil(store.lastSynced)
        XCTAssertNil(store.syncError)
        XCTAssertNotNil(store.settings)
    }

    func testForgetClearsSecrets() async throws {
        let store = FilesStore(service: SampleFiles())
        let work = try await work(store)
        try await store.open(folderID: work.id, password: "orbit")
        store.forget()
        XCTAssertNil(store.listing(nil))
        XCTAssertTrue(store.needsVerification(.folder(work)))
        do {
            try await store.load(work.id)
            XCTFail("password survived sign-out")
        } catch {
            XCTAssertEqual(error as? OrbitError, .folderLocked)
        }
    }

    func testMutationReloadsFolderAndPollingFollowsTranscodes() async throws {
        let store = FilesStore(service: SampleFiles())
        try await store.load(nil)
        XCTAssertTrue(store.needsPolling(nil), "the sample video is converting")
        let folder = try await store.createFolder(name: "New", in: nil)
        XCTAssertTrue(store.listing(nil)!.folders.contains(folder))
        try await store.delete([.folder(folder)], from: nil)
        XCTAssertFalse(store.listing(nil)!.folders.contains { $0.id == folder.id })
    }

    // Final review fixes

    func testForbiddenProbeRoutesMediaToUnlock() async throws {
        let store = FilesStore(service: SampleFiles())
        try await store.search("contract")
        let hit = store.searchResults!.files.first!
        do {
            try await store.probe(hit)
            XCTFail("probe passed on a locked file")
        } catch {
            XCTAssertEqual(error as? OrbitError, .forbidden)
        }
        XCTAssertNil(store.resolvedURL(for: hit))
    }

    func testDownloadWritesFileToDisk() async throws {
        let store = FilesStore(service: SampleFiles())
        try await store.load(nil)
        let notes = store.listing(nil)!.files.first { $0.filename == "Notes.md" }!
        let url = try await store.download(notes)
        XCTAssertEqual(url.lastPathComponent, "Notes.md")
        XCTAssertTrue(String(decoding: try Data(contentsOf: url), as: UTF8.self).hasPrefix("# Orbit"))
    }

    func testRefreshFolderOfSearchHitMovesConversion() async throws {
        let store = FilesStore(service: SampleFiles())
        try await store.search("offsite")
        let video = store.searchResults!.files.first!
        let before = video.transcodeProgress ?? 0
        await store.refreshFolder(of: video)
        XCTAssertGreaterThan(store.file(video.id)?.transcodeProgress ?? 100, before)
    }

    func testPartialBulkFailureStillRefreshes() async throws {
        let store = FilesStore(service: SampleFiles())
        try await store.load(nil)
        let root = store.listing(nil)!
        let group = root.folders.first { $0.isGroupRoot }!
        let music = root.folders.first { $0.name == "Music" }!
        do {
            try await store.delete([.folder(music), .folder(group)], from: nil)
            XCTFail("deleting a group root should fail")
        } catch {}
        XCTAssertFalse(store.listing(nil)!.folders.contains { $0.id == music.id }, "the delete that worked shows")
    }

    func testLostPasswordDropsCachedListing() async throws {
        let service = SampleFiles()
        let store = FilesStore(service: service)
        let work = try await work(store)
        try await store.open(folderID: work.id, password: "orbit")
        _ = try await service.setFolderPassword(work.id, "changed")
        do {
            try await store.load(work.id)
            XCTFail("old password still opened it")
        } catch {}
        XCTAssertNil(store.listing(work.id), "nothing protected stays on screen")
    }

    // One password for a folder and everything inside it

    /// Whether a folder opens without the password prompt.
    private func opens(_ store: FilesStore, _ id: String) async throws -> Bool {
        do { try await store.load(id) } catch OrbitError.folderLocked { return false }
        return true
    }

    func testOneUnlockOpensEverySubfolder() async throws {
        let service = SampleFiles()
        let store = FilesStore(service: service)
        let work = try await work(store)
        var inside: [String] = []
        for i in 1...10 { inside.append(try await service.createFolder(name: "Sub \(i)", parentID: work.id).id) }
        inside.append(try await service.createFolder(name: "Deep", parentID: inside[9]).id)
        try await store.open(folderID: work.id, password: "orbit")
        for id in inside {
            let opened = try await opens(store, id)
            XCTAssertTrue(opened, "asked again for a folder inside the open one")
        }
    }

    func testUnlockingASubfolderFirstOpensTheRestToo() async throws {
        // From a link or a search, before the folder that holds the password was ever listed.
        let service = SampleFiles()
        let store = FilesStore(service: service)
        let all = try await service.allFolders()
        let id = { (name: String) in all.first { $0.name == name }!.id }
        try await store.open(folderID: id("Reports"), password: "orbit")
        for name in ["Reviews", "Work"] {
            let opened = try await opens(store, id(name))
            XCTAssertTrue(opened, "\(name) asked for the same password again")
        }
    }

    func testAnotherPasswordInsideStillAsks() async throws {
        let service = SampleFiles()
        let store = FilesStore(service: service)
        let work = try await work(store)
        let same = try await service.createFolder(name: "Same", parentID: work.id)
        let other = try await service.createFolder(name: "Other", parentID: work.id)
        _ = try await service.setFolderPassword(same.id, "orbit")
        _ = try await service.setFolderPassword(other.id, "different")
        try await store.open(folderID: work.id, password: "orbit")
        let sameOpens = try await opens(store, same.id)
        XCTAssertTrue(sameOpens, "the same password again")
        let otherOpens = try await opens(store, other.id)
        XCTAssertFalse(otherOpens, "its own password is a lock of its own")
        try await store.open(folderID: other.id, password: "different")
        let workOpens = try await opens(store, work.id)
        XCTAssertTrue(workOpens, "the outer password is still known")
    }

    func testPasswordChangedElsewhereIsAskedForOnce() async throws {
        let service = SampleFiles()
        let store = FilesStore(service: service)
        let work = try await work(store)
        try await store.open(folderID: work.id, password: "orbit")
        let inside = store.listing(work.id)!.folders
        for f in inside { try await store.load(f.id) }
        _ = try await service.setFolderPassword(work.id, "changed")
        let stale = try await opens(store, inside[0].id)
        XCTAssertFalse(stale)
        try await store.open(folderID: inside[0].id, password: "changed")
        for id in [inside[1].id, work.id] {
            let opened = try await opens(store, id)
            XCTAssertTrue(opened, "the new password was given already")
        }
    }

    func testSearchHitsOpenWithTheirFoldersPassword() async throws {
        let store = FilesStore(service: SampleFiles())
        let work = try await work(store)
        try await store.open(folderID: work.id, password: "orbit")
        try await store.search("report")
        let hit = store.searchResults!.files.first { $0.filename == "Q3 report.pdf" }!
        XCTAssertNil(store.resolvedURL(for: hit))
        let opened = try await store.autoUnlock(.file(hit))
        XCTAssertTrue(opened, "its folder is open already")
        XCTAssertNotNil(store.resolvedURL(for: hit))
    }

    func testPasswordTypedForAHitOpensItsFolder() async throws {
        let store = FilesStore(service: SampleFiles())
        try await store.search("contract")
        try await store.unlock(store.searchResults!.files.first!, password: "orbit")
        try await store.search("review notes")
        let opened = try await store.autoUnlock(.file(store.searchResults!.files.first!))
        XCTAssertTrue(opened, "same folder, same password")
        let folder = try await work(store)
        let folderOpens = try await opens(store, folder.id)
        XCTAssertTrue(folderOpens)
    }

    func testAFilesOwnPasswordDoesNotOpenItsFolder() async throws {
        let service = SampleFiles()
        let store = FilesStore(service: service)
        let work = try await work(store)
        let contract = try await service.search("contract").files.first!
        _ = try await service.setFilePassword(contract.id, "own")
        try await store.search("contract")
        try await store.unlock(store.searchResults!.files.first!, password: "own")
        let opened = try await opens(store, work.id)
        XCTAssertFalse(opened)
    }

    func testHitInAFolderMadeElsewhereOpens() async throws {
        let service = SampleFiles()
        let store = FilesStore(service: service)
        let work = try await work(store)
        try await store.open(folderID: work.id, password: "orbit")
        // Made on the web after the password was given here.
        let late = try await service.createFolder(name: "Late", parentID: store.listing(work.id)!.folders[0].id)
        try await store.search("late")
        let opened = try await opens(store, store.searchResults!.folders.first!.id)
        XCTAssertTrue(opened)
        XCTAssertEqual(store.listing(late.id)?.breadcrumbs.count, 3)
    }
}
