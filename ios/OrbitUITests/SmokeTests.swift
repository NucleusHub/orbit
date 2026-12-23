import XCTest

/// The main flows, end to end on sample data.
final class SmokeTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-resetAll", "-sampleData", "-skipWelcome", "-signedIn", "-appearance", "dark", "-view", "list"]
        app.launch()
    }

    private func tapText(_ text: String, timeout: TimeInterval = 8) {
        let element = app.staticTexts[text].firstMatch
        XCTAssertTrue(element.waitForExistence(timeout: timeout), "\(text) never showed")
        element.tap()
    }

    func testOpenFolderPreviewAndBack() {
        tapText("Photos")
        tapText("Beach.png")
        let close = app.buttons["Close"]
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        close.tap()
        XCTAssertTrue(app.staticTexts["Summer 2026"].waitForExistence(timeout: 3))
        app.buttons["Back"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Orbit"].waitForExistence(timeout: 3))
    }

    func testProtectedFolderRejectsWrongPassword() {
        tapText("Work")
        let field = app.secureTextFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("nope")
        app.buttons["Unlock"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Wrong password"].waitForExistence(timeout: 3))
        XCTAssertTrue(field.exists, "the prompt stays open")
        field.tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 4) + "orbit")
        app.buttons["Unlock"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Contract.pdf"].waitForExistence(timeout: 5))
    }

    func testSelectTwoFiles() {
        XCTAssertTrue(app.staticTexts["Notes.md"].waitForExistence(timeout: 8))
        app.buttons["More"].tap()
        app.buttons["Select"].tap()
        app.staticTexts["Notes.md"].tap()
        app.staticTexts["Backup.zip"].tap()
        XCTAssertTrue(app.staticTexts["2 selected"].waitForExistence(timeout: 3))
        app.buttons["Done"].tap()
        XCTAssertFalse(app.staticTexts["2 selected"].exists)
    }

    func testNewFolderAppears() {
        XCTAssertTrue(app.staticTexts["Notes.md"].waitForExistence(timeout: 8))
        app.buttons["Add"].tap()
        app.buttons["New folder"].tap()
        let name = app.textFields["Name"]
        XCTAssertTrue(name.waitForExistence(timeout: 3))
        name.typeText("Receipts\n")
        XCTAssertTrue(app.staticTexts["Receipts"].waitForExistence(timeout: 5))
    }

    private func deleteMusic() {
        app.buttons["More"].tap()
        app.buttons["Select"].tap()
        app.staticTexts["Music"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["1 selected"].waitForExistence(timeout: 3))
        app.buttons["Delete"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["You can put it back from the Trash. Everything inside goes too."].waitForExistence(timeout: 3))
        // The dialog's button is on top of the bar's.
        app.buttons.matching(identifier: "Delete").allElementsBoundByIndex.last { $0.isHittable }?.tap()
        XCTAssertTrue(app.staticTexts["Music"].firstMatch.waitForNonExistence(timeout: 5))
    }

    func testDeletePutBackAndDeleteForever() {
        let music = app.staticTexts["Music"].firstMatch
        XCTAssertTrue(music.waitForExistence(timeout: 8))
        deleteMusic()

        app.buttons["More"].tap()
        app.buttons["Trash"].tap()
        let menu = app.buttons["Actions for Music"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "trash"
        shot.lifetime = .keepAlways
        add(shot)
        menu.tap()
        app.buttons["Put back"].tap()
        XCTAssertTrue(app.staticTexts["The Trash is empty"].waitForExistence(timeout: 5))

        // Swiping back from the edge works here as everywhere.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        XCTAssertTrue(music.waitForExistence(timeout: 5))

        deleteMusic()
        app.buttons["More"].tap()
        app.buttons["Trash"].tap()
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        menu.tap()
        app.buttons["Delete forever"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["This can't be undone."].waitForExistence(timeout: 3))
        app.buttons["Delete forever"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["The Trash is empty"].waitForExistence(timeout: 5))
    }

    func testSettingsHasSyncNow() {
        app.buttons["Settings"].firstMatch.tap()
        let sync = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Sync now'")).firstMatch
        XCTAssertTrue(sync.waitForExistence(timeout: 5))
        sync.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Synced'")).firstMatch.waitForExistence(timeout: 5))
    }

    func testOnePasswordOpensEverySubfolder() {
        tapText("Work")
        app.typePassword("orbit")
        for (folder, file) in [("Reports", "Q3 report.pdf"), ("Reviews", "Review notes.txt")] {
            tapText(folder)
            XCTAssertTrue(app.staticTexts[file].waitForExistence(timeout: 5), "\(folder) didn't open")
            XCTAssertFalse(app.secureTextFields.firstMatch.exists, "\(folder) asked for the password again")
            app.buttons["Back"].firstMatch.tap()
        }
    }

    func testSearchHitInProtectedFolderAsksOnce() {
        app.buttons["Search"].firstMatch.tap()
        app.typeText("re")
        tapText("Q3 report.pdf")
        app.typePassword("orbit")
        XCTAssertTrue(app.buttons["Share or save"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["This file is in a protected folder."].exists)
        // The search field behind the preview has one too.
        app.buttons.matching(identifier: "Close").allElementsBoundByIndex.last!.tap()
        tapText("Review notes.txt")
        XCTAssertTrue(app.buttons["Share or save"].waitForExistence(timeout: 5), "another hit in the same folder")
        XCTAssertFalse(app.secureTextFields.firstMatch.exists, "the same password was asked for again")
    }

    func testDragFileOntoFolder() {
        app.terminate()
        app.launchArguments = ["-resetAll", "-sampleData", "-skipWelcome", "-signedIn", "-appearance", "dark", "-view", "grid"]
        app.launch()
        let notes = app.buttons["Notes.md"].firstMatch
        XCTAssertTrue(notes.waitForExistence(timeout: 8))
        // A short lift starts the drag; a longer press opens the menu, which synthetic touches can't turn into a drag.
        notes.press(forDuration: 0.5, thenDragTo: app.buttons["Music"].firstMatch, withVelocity: .slow, thenHoldForDuration: 1.0)
        XCTAssertTrue(app.staticTexts["Moved “Notes.md” to Music"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Notes.md"].exists)
        app.buttons["Music"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Notes.md"].waitForExistence(timeout: 5))
    }

    // Preview pager and zoom

    func testSwipeBetweenFiles() {
        tapText("Lake at dawn.jpg")
        XCTAssertTrue(app.staticTexts["1 of 5"].waitForExistence(timeout: 5))
        app.swipeLeft()
        XCTAssertTrue(app.staticTexts["2 of 5"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.staticTexts["Team offsite.mov"].exists)
        app.swipeRight()
        XCTAssertTrue(app.staticTexts["1 of 5"].waitForExistence(timeout: 3))
    }

    func testZoomedImagePansInsteadOfPaging() {
        tapText("Lake at dawn.jpg")
        let photo = app.scrollViews["Lake at dawn.jpg"].firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 5))
        photo.doubleTap()
        sleep(1)
        photo.swipeLeft()
        XCTAssertTrue(app.staticTexts["1 of 5"].exists, "a zoomed photo pans, it doesn't change the file")
        photo.doubleTap()
        sleep(1)
        app.swipeLeft()
        XCTAssertTrue(app.staticTexts["2 of 5"].waitForExistence(timeout: 3))
    }
}

/// Face ID locks with a scripted Face ID (the simulator has no face).
final class FaceIDTests: XCTestCase {
    private func launch(faceID: String, lock: String? = nil) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-resetAll", "-sampleData", "-skipWelcome", "-signedIn", "-view", "list", "-faceID", faceID]
            + (lock.map { ["-faceIDLock", $0] } ?? [])
        app.launch()
        return app
    }

    func testFailedFaceIDKeepsStrictFolderClosed() {
        let app = launch(faceID: "fail", lock: "Photos:strict")
        let photos = app.staticTexts["Photos"].firstMatch
        XCTAssertTrue(photos.waitForExistence(timeout: 8))
        photos.tap()
        XCTAssertTrue(app.staticTexts["Face ID didn't recognize you."].waitForExistence(timeout: 3))
        XCTAssertFalse(app.staticTexts["Summer 2026"].exists)
        XCTAssertFalse(app.secureTextFields.firstMatch.exists, "a strict lock offers no password")
    }

    func testPassingFaceIDOpensFolder() {
        let app = launch(faceID: "pass", lock: "Photos")
        let photos = app.staticTexts["Photos"].firstMatch
        XCTAssertTrue(photos.waitForExistence(timeout: 8))
        photos.tap()
        XCTAssertTrue(app.staticTexts["Summer 2026"].waitForExistence(timeout: 5))
    }

    func testFaceIDFillsInSavedPasswordAfterBackground() {
        let app = launch(faceID: "pass", lock: "Work:strict")
        let work = app.staticTexts["Work"].firstMatch
        XCTAssertTrue(work.waitForExistence(timeout: 8))
        work.tap()
        // The first time on this device the server still needs the password once.
        XCTAssertTrue(app.staticTexts["Next time, Face ID is enough on this iPhone."].waitForExistence(timeout: 5))
        app.typePassword("orbit")
        XCTAssertTrue(app.staticTexts["Contract.pdf"].waitForExistence(timeout: 5))

        XCUIDevice.shared.press(.home)
        sleep(2)
        app.activate()
        let unlock = app.buttons["Unlock with Face ID"].firstMatch
        XCTAssertTrue(unlock.waitForExistence(timeout: 5), "relocked after the background")
        unlock.tap()
        XCTAssertTrue(app.staticTexts["Contract.pdf"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.secureTextFields.firstMatch.exists, "Face ID stood in for the password")
        app.staticTexts["Reports"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Q3 report.pdf"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.secureTextFields.firstMatch.exists, "a subfolder asked for the password after Face ID")
    }

    func testLockingAProtectedFolderNeedsOnlyFaceIDLater() {
        let app = launch(faceID: "pass")
        let work = app.staticTexts["Work"].firstMatch
        XCTAssertTrue(work.waitForExistence(timeout: 8))
        work.press(forDuration: 1.2)
        app.buttons["Lock with Face ID"].tap()
        app.buttons["Face ID only"].tap()
        app.typePassword("orbit")
        XCTAssertTrue(app.staticTexts["Locked with Face ID"].waitForExistence(timeout: 5))

        XCUIDevice.shared.press(.home)
        sleep(2)
        app.activate()
        XCTAssertTrue(work.waitForExistence(timeout: 5))
        work.tap()
        XCTAssertTrue(app.staticTexts["Contract.pdf"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.secureTextFields.firstMatch.exists, "it asked for the password after Face ID")
    }

    func testLockFromMenu() {
        let app = launch(faceID: "pass")
        let docs = app.staticTexts["Documents"].firstMatch
        XCTAssertTrue(docs.waitForExistence(timeout: 8))
        docs.press(forDuration: 1.2)
        app.buttons["Lock with Face ID"].tap()
        app.buttons["Face ID only"].tap()
        XCTAssertTrue(app.staticTexts["Locked with Face ID"].waitForExistence(timeout: 3))
    }
}

private extension XCUIApplication {
    /// Fills in the password prompt.
    func typePassword(_ password: String) {
        let field = secureTextFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "no password prompt")
        field.tap()
        field.typeText(password)
        buttons["Unlock"].firstMatch.tap()
    }
}
