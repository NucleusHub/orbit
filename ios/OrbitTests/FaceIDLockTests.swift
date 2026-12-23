import XCTest
@testable import Orbit

/// Scripted Face ID: answers with `next` and records what was asked.
final class FakeAuthenticator: Authenticator, @unchecked Sendable {
    var next: BiometricOutcome = .success
    private(set) var asked: [(strict: Bool, passwordFallback: Bool)] = []

    func authenticate(reason: String, strict: Bool, passwordFallback: Bool) async -> BiometricOutcome {
        asked.append((strict, passwordFallback))
        return next
    }
}

@MainActor
final class FaceIDLockTests: XCTestCase {
    private func setup() async throws -> (FilesStore, FakeAuthenticator, SampleFiles) {
        let service = SampleFiles()
        let auth = FakeAuthenticator()
        let store = FilesStore(service: service, authenticator: auth, vault: MemoryVault())
        try await store.load(nil)
        return (store, auth, service)
    }

    private func folder(_ store: FilesStore, _ name: String, in parent: String? = nil) async throws -> OrbitFolder {
        try await store.load(parent)
        return store.listing(parent)!.folders.first { $0.name == name }!
    }

    func testSettingsDecodeLocksAndDefaultToNone() throws {
        let with = try OrbitAPI.decoder().decode(OrbitSettings.self, from: Data(#"{"transcodeVideos":true,"convertImages":false,"faceIdLocks":{"abc":{"strict":true}}}"#.utf8))
        XCTAssertEqual(with.faceIdLocks["abc"], FaceIDLock(strict: true))
        let without = try OrbitAPI.decoder().decode(OrbitSettings.self, from: Data(#"{"transcodeVideos":true,"convertImages":true}"#.utf8))
        XCTAssertTrue(without.faceIdLocks.isEmpty)
    }

    func testLockedFolderCoversItsSubfoldersAndFiles() async throws {
        let (store, _, _) = try await setup()
        let photos = try await folder(store, "Photos")
        try await store.setFaceIDLock(.folder(photos), strict: false)
        let summer = try await folder(store, "Summer 2026", in: photos.id)
        let inside = try await store.service.browse(summer.id, password: nil).files.first!
        await store.loadTree()
        XCTAssertTrue(store.isFaceIDLocked(folderID: photos.id))
        XCTAssertTrue(store.isFaceIDLocked(folderID: summer.id), "a subfolder inherits the lock")
        XCTAssertTrue(store.isFaceIDLocked(.file(inside)))
        XCTAssertFalse(store.isFaceIDLocked(folderID: nil))
    }

    func testUnlockLastsUntilBackground() async throws {
        let (store, auth, _) = try await setup()
        let photos = try await folder(store, "Photos")
        try await store.setFaceIDLock(.folder(photos), strict: false)
        let opened = await store.passFaceID(for: .folder(photos))
        XCTAssertEqual(opened, .success)
        XCTAssertFalse(store.isFaceIDLocked(folderID: photos.id))
        XCTAssertEqual(auth.asked.last?.strict, false)
        store.relockFaceID()
        XCTAssertTrue(store.isFaceIDLocked(folderID: photos.id))
    }

    func testStrictLockHasNoFallbackAndStaysLockedOnFailure() async throws {
        let (store, auth, _) = try await setup()
        let work = try await folder(store, "Work")
        try await store.setFaceIDLock(.folder(work), strict: true)
        auth.next = .failed("Face ID is locked")
        let outcome = await store.passFaceID(for: .folder(work))
        XCTAssertEqual(outcome, .failed("Face ID is locked"))
        XCTAssertEqual(auth.asked.last?.strict, true)
        XCTAssertEqual(auth.asked.last?.passwordFallback, false, "strict never offers the Orbit password")
        XCTAssertTrue(store.isFaceIDLocked(folderID: work.id))
    }

    func testRelaxedLockOnPasswordItemOffersPassword() async throws {
        let (store, auth, _) = try await setup()
        let work = try await folder(store, "Work")
        try await store.setFaceIDLock(.folder(work), strict: false)
        auth.next = .usePassword
        let outcome = await store.passFaceID(for: .folder(work))
        XCTAssertEqual(outcome, .usePassword)
        XCTAssertEqual(auth.asked.last?.passwordFallback, true)
        // The password prompt succeeding counts as passing the lock.
        try await store.open(folderID: work.id, password: "orbit")
        XCTAssertFalse(store.isFaceIDLocked(folderID: work.id))
    }

    func testLocksSyncThroughServerSettings() async throws {
        let (store, _, service) = try await setup()
        let photos = try await folder(store, "Photos")
        try await store.setFaceIDLock(.folder(photos), strict: true)
        let other = FilesStore(service: service, authenticator: FakeAuthenticator())
        await other.syncNow()
        XCTAssertEqual(other.faceIDLock(for: photos.id), FaceIDLock(strict: true), "another device sees it")
        _ = await store.passFaceID(for: .folder(photos))
        try await store.setFaceIDLock(.folder(photos), strict: nil)
        await other.syncNow()
        XCTAssertNil(other.faceIDLock(for: photos.id))
    }

    // Review fixes

    func testUnreadableSettingsFailClosed() async throws {
        let service = SampleFiles()
        service.failSettings = true
        let store = FilesStore(service: service, authenticator: FakeAuthenticator())
        do {
            try await store.load(nil)
            XCTFail("browsed without knowing the locks")
        } catch {}
        XCTAssertNil(store.listing(nil))
        do {
            try await store.search("a")
            XCTFail("searched without knowing the locks")
        } catch {}
        XCTAssertNil(store.searchResults)
    }

    func testSearchHidesWhatsInsideLockedFolders() async throws {
        let (store, _, _) = try await setup()
        let photos = try await folder(store, "Photos")
        try await store.setFaceIDLock(.folder(photos), strict: false)
        try await store.search("summer")
        XCTAssertEqual(store.searchResults?.folders.count, 0, "a subfolder's name stays hidden")
        try await store.search("beach")
        XCTAssertEqual(store.searchResults?.files.count, 0)
        _ = await store.passFaceID(for: .folder(photos))
        XCTAssertEqual(store.searchResults?.files.map(\.filename), ["Beach.png"], "passing the lock shows them")
    }

    func testInnerPasswordDoesNotPassOuterLock() async throws {
        let (store, auth, service) = try await setup()
        let documents = try await folder(store, "Documents")
        let invoices = try await folder(store, "Invoices", in: documents.id)
        _ = try await service.setFolderPassword(invoices.id, "inner")
        try await store.load(documents.id)
        let protectedInvoices = store.listing(documents.id)!.folders.first { $0.id == invoices.id }!
        try await store.setFaceIDLock(.folder(documents), strict: false)
        auth.next = .usePassword
        _ = await store.passFaceID(for: .folder(protectedInvoices))
        XCTAssertEqual(auth.asked.last?.passwordFallback, false, "the password only stands in for the item's own lock")
        try await store.open(folderID: invoices.id, password: "inner")
        XCTAssertTrue(store.isFaceIDLocked(folderID: documents.id))
    }

    func testRelockDropsLockedListings() async throws {
        let (store, _, _) = try await setup()
        let photos = try await folder(store, "Photos")
        try await store.setFaceIDLock(.folder(photos), strict: false)
        _ = await store.passFaceID(for: .folder(photos))
        try await store.load(photos.id)
        XCTAssertNotNil(store.listing(photos.id))
        store.relockFaceID()
        XCTAssertNil(store.listing(photos.id), "nothing from a locked folder stays in memory")
        XCTAssertNotNil(store.listing(nil))
    }

    func testLockSurvivesTheTrashUntilDeletedForever() async throws {
        let (store, _, _) = try await setup()
        let music = try await folder(store, "Music")
        try await store.setFaceIDLock(.folder(music), strict: false)
        _ = await store.passFaceID(for: .folder(music))
        try await store.delete([.folder(music)], from: nil)
        store.relockFaceID()
        try await store.loadTrash()
        let item = store.trash!.items[0]
        XCTAssertTrue(store.isFaceIDLocked(item.ref), "still locked in the Trash")
        try await store.restore(item)
        XCTAssertTrue(store.isFaceIDLocked(folderID: music.id), "and after coming back")
        try await store.delete([.folder(music)], from: nil)
        try await store.loadTrash()
        try await store.deleteForever(store.trash!.items[0])
        XCTAssertNil(store.faceIDLock(for: music.id))
    }

    // Face ID stands in for a saved Orbit password

    private func vaulted() async throws -> (FilesStore, MemoryVault, SampleFiles, OrbitFolder) {
        let service = SampleFiles()
        let vault = MemoryVault()
        let store = FilesStore(service: service, authenticator: FakeAuthenticator(), vault: vault)
        try await store.load(nil)
        let work = store.listing(nil)!.folders.first { $0.name == "Work" }!
        try await store.setFaceIDLock(.folder(work), strict: true)
        return (store, vault, service, work)
    }

    func testFaceIDFillsInTheSavedPassword() async throws {
        let (store, vault, _, work) = try await vaulted()
        _ = await store.passFaceID(for: .folder(work))
        do {
            try await store.load(work.id)
            XCTFail("the first time needs the password")
        } catch {
            XCTAssertEqual(error as? OrbitError, .folderLocked)
        }
        try await store.open(folderID: work.id, password: "orbit")
        XCTAssertEqual(vault.password(for: work.id), "orbit", "kept on this device for next time")

        store.relockFaceID()
        do {
            try await store.load(work.id)
            XCTFail("relocked, so the saved password mustn't open it without Face ID")
        } catch {}
        _ = await store.passFaceID(for: .folder(work))
        try await store.load(work.id)
        XCTAssertEqual(store.listing(work.id)?.files.count, 2, "Face ID alone opened it")
        XCTAssertFalse(store.needsVerification(.folder(work)), "edits don't ask for the password either")
    }

    func testStaleSavedPasswordIsForgotten() async throws {
        let (store, vault, service, work) = try await vaulted()
        _ = await store.passFaceID(for: .folder(work))
        try await store.open(folderID: work.id, password: "orbit")
        _ = try await service.setFolderPassword(work.id, "changed")
        store.relockFaceID()
        _ = await store.passFaceID(for: .folder(work))
        do {
            try await store.load(work.id)
            XCTFail("old password opened it")
        } catch {
            XCTAssertEqual(error as? OrbitError, .folderLocked)
        }
        XCTAssertNil(vault.password(for: work.id))
    }

    func testFaceIDUnlocksSavedFilePassword() async throws {
        let service = SampleFiles()
        let vault = MemoryVault()
        let store = FilesStore(service: service, authenticator: FakeAuthenticator(), vault: vault)
        try await store.load(nil)
        let documents = store.listing(nil)!.folders.first { $0.name == "Documents" }!
        try await store.load(documents.id)
        let passport = store.listing(documents.id)!.files.first { $0.filename == "Passport.jpg" }!
        try await store.setFaceIDLock(.file(passport), strict: false)
        _ = await store.passFaceID(for: .file(passport))
        try await store.unlock(passport, password: "orbit")
        store.relockFaceID()
        XCTAssertNil(store.resolvedURL(for: passport))
        _ = await store.passFaceID(for: .file(passport))
        let opened = try await store.autoUnlock(.file(passport))
        XCTAssertTrue(opened)
        XCTAssertNotNil(store.resolvedURL(for: passport))
    }

    func testSignOutForgetsSavedPasswords() async throws {
        let (store, vault, _, work) = try await vaulted()
        _ = await store.passFaceID(for: .folder(work))
        try await store.open(folderID: work.id, password: "orbit")
        store.forget()
        XCTAssertNil(vault.password(for: work.id))
    }

    // Face ID set: the password is never asked for after it

    private func opens(_ store: FilesStore, _ id: String) async throws -> Bool {
        do { try await store.load(id) } catch OrbitError.folderLocked { return false }
        return true
    }

    /// The app in the background and back, then Face ID for one item.
    private func comeBack(_ store: FilesStore, to item: ItemRef) async {
        store.relockFaceID()
        let outcome = await store.passFaceID(for: item)
        XCTAssertEqual(outcome, .success)
    }

    func testFaceIDAloneOpensEverySubfolder() async throws {
        let (store, vault, service, work) = try await vaulted()
        for i in 1...10 { _ = try await service.createFolder(name: "Sub \(i)", parentID: work.id) }
        _ = await store.passFaceID(for: .folder(work))
        try await store.open(folderID: work.id, password: "orbit")
        await comeBack(store, to: .folder(work))
        try await store.load(work.id)
        let inside = store.listing(work.id)!.folders
        XCTAssertEqual(inside.count, 12)
        for f in inside {
            let opened = try await opens(store, f.id)
            XCTAssertTrue(opened, "\(f.name) asked for the password after Face ID")
            XCTAssertNil(vault.password(for: f.id), "one saved password is enough")
        }
        store.relockFaceID()
        let withoutFaceID = try await opens(store, inside[0].id)
        XCTAssertFalse(withoutFaceID)
    }

    func testLockingAFolderHandsItsPasswordToFaceID() async throws {
        let (store, _, _) = try await setup()
        let work = try await folder(store, "Work")
        try await store.open(folderID: work.id, password: "orbit")
        try await store.setFaceIDLock(.folder(work), strict: true)
        await comeBack(store, to: .folder(work))
        let opened = try await opens(store, work.id)
        XCTAssertTrue(opened, "the password was given before the lock was set")
    }

    func testPasswordSetOnALockedItemIsHandedToFaceID() async throws {
        let (store, _, _) = try await setup()
        let music = try await folder(store, "Music")
        try await store.setFaceIDLock(.folder(music), strict: true)
        _ = await store.passFaceID(for: .folder(music))
        try await store.setPassword([.folder(music)], "secret", in: nil)
        await comeBack(store, to: .folder(music))
        let opened = try await opens(store, music.id)
        XCTAssertTrue(opened, "the password was just set here")

        let notes = store.listing(nil)!.files.first { $0.filename == "Notes.md" }!
        try await store.setFaceIDLock(.file(notes), strict: true)
        _ = await store.passFaceID(for: .file(notes))
        try await store.setPassword([.file(notes)], "secret", in: nil)
        await comeBack(store, to: .file(notes))
        let file = store.listing(nil)!.files.first { $0.id == notes.id }!
        let unlocked = try await store.autoUnlock(.file(file))
        XCTAssertTrue(unlocked)
    }

    func testLockingAFileHandsItsPasswordToFaceID() async throws {
        let (store, _, _) = try await setup()
        let documents = try await folder(store, "Documents")
        try await store.load(documents.id)
        let passport = store.listing(documents.id)!.files.first { $0.filename == "Passport.jpg" }!
        try await store.unlock(passport, password: "orbit")
        try await store.setFaceIDLock(.file(passport), strict: true)
        await comeBack(store, to: .file(passport))
        let opened = try await store.autoUnlock(.file(passport))
        XCTAssertTrue(opened)
    }

    func testSubfolderWithFaceIDNeedsNoPasswordAfterARestart() async throws {
        let service = SampleFiles()
        let vault = MemoryVault()
        let store = FilesStore(service: service, authenticator: FakeAuthenticator(), vault: vault)
        let work = try await folder(store, "Work")
        try await store.open(folderID: work.id, password: "orbit")
        let reports = store.listing(work.id)!.folders.first { $0.name == "Reports" }!
        try await store.setFaceIDLock(.folder(reports), strict: true)

        let restarted = FilesStore(service: service, authenticator: FakeAuthenticator(), vault: vault)
        try await restarted.ensureKnown(reports.id)
        _ = await restarted.passFaceID(for: .folder(reports))
        let opened = try await opens(restarted, reports.id)
        XCTAssertTrue(opened, "Face ID was set on it while its password was known")
        let workOpens = try await opens(restarted, work.id)
        XCTAssertFalse(workOpens, "Face ID on a subfolder doesn't open the folder around it")
    }

    func testPasswordChangedElsewhereIsSavedAgainForFaceID() async throws {
        let (store, _, service, work) = try await vaulted()
        _ = await store.passFaceID(for: .folder(work))
        try await store.open(folderID: work.id, password: "orbit")
        let inside = store.listing(work.id)!.folders
        _ = try await service.setFolderPassword(work.id, "changed")
        await comeBack(store, to: .folder(work))
        let stale = try await opens(store, inside[0].id)
        XCTAssertFalse(stale)
        try await store.open(folderID: inside[0].id, password: "changed")
        await comeBack(store, to: .folder(work))
        for id in [work.id, inside[0].id, inside[1].id] {
            let opened = try await opens(store, id)
            XCTAssertTrue(opened, "the new password was typed once")
        }
    }

    func testAnOpenFolderDoesNotGetAFilePastItsFaceID() async throws {
        let (store, _, service) = try await setup()
        let work = try await folder(store, "Work")
        try await store.open(folderID: work.id, password: "orbit")
        let contract = store.listing(work.id)!.files.first { $0.filename == "Contract.pdf" }!
        _ = try await service.setFilePassword(contract.id, "orbit")
        try await store.setFaceIDLock(.file(contract), strict: true)
        try await store.load(work.id)
        store.relockFaceID()
        let file = store.listing(work.id)!.files.first { $0.id == contract.id }!
        let opened = try await store.autoUnlock(.file(file))
        XCTAssertFalse(opened, "the folder's password must not stand in for Face ID")
        do {
            _ = try await store.data(for: file)
            XCTFail("read without Face ID")
        } catch { XCTAssertEqual(error as? OrbitError, .forbidden) }
        await comeBack(store, to: .file(file))
        let data = try await store.data(for: file)
        XCTAssertFalse(data.isEmpty)
    }

    func testNoConnectionKeepsTheSavedPassword() async throws {
        let (store, vault, service, work) = try await vaulted()
        _ = await store.passFaceID(for: .folder(work))
        try await store.open(folderID: work.id, password: "orbit")
        await comeBack(store, to: .folder(work))
        service.offline = true
        do {
            _ = try await store.autoUnlock(.folder(work))
            XCTFail("unlocked without a connection")
        } catch {
            XCTAssertTrue(error is URLError, "the problem is the connection, not the password")
        }
        XCTAssertEqual(vault.password(for: work.id), "orbit")
    }

    /// Turning Face ID on for a protected item asks for its password then, not after the next Face ID.
    func testTurningFaceIDOnAsksForAnUnknownPasswordFirst() async throws {
        let (store, auth, _) = try await setup()
        let work = try await folder(store, "Work")
        let navigator = Navigator()
        ItemActions(files: store, navigator: navigator, folderID: nil).setFaceIDLock(.folder(work), strict: true)
        try await eventually { navigator.sheet == .unlock(.folder(work)) }
        XCTAssertTrue(auth.asked.isEmpty)
        XCTAssertNil(store.faceIDLock(for: work.id))
        try await store.open(folderID: work.id, password: "orbit")
        navigator.afterUnlock?()
        try await eventually { store.faceIDLock(for: work.id) == FaceIDLock(strict: true) }
        await comeBack(store, to: .folder(work))
        let opened = try await opens(store, work.id)
        XCTAssertTrue(opened)
    }

    private func eventually(_ condition: () -> Bool) async throws {
        for _ in 0..<100 where !condition() { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(condition(), "never happened")
    }
}
