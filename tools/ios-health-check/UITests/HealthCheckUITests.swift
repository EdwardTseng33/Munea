import XCTest

// 走使用者真的會走的路：開場 → 同意 → 設定的 Apple 健康 → 連接 → 系統授權畫面真的點 → 狀態頁看到一樣的數字。
// 只看畫面上的字，不碰 App 內部。模擬器證明「資料進了 Apple 健康，沐寧就讀得到」；
// 各牌手錶有沒有把資料交給 Apple 健康，要真的手錶才驗得到。
final class HealthCheckUITests: XCTestCase {
    private let munea = XCUIApplication(bundleIdentifier: "net.munea.app")
    private let seeder = XCUIApplication(bundleIdentifier: "net.munea.healthseeder")

    override func setUp() {
        continueAfterFailure = false
    }

    func testNumbersFromAppleHealthShowUpInMunea() {
        seed(second: false)

        openMunea()
        passIntroAndConsent()
        openConnectPage()
        shot("1-before-connect")
        // 還沒連接的人，不可以看到系統的英文錯誤
        let raw = munea.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'not determined' OR label CONTAINS[c] 'couldn\\'t read'")).firstMatch
        XCTAssertFalse(raw.exists, "還沒連接就把系統錯誤秀給人看：\(raw.exists ? raw.label : "")")
        tapWeb(["Connect", "連接"], timeout: 20)
        // 授權逾時的話，沐寧會請人再試一次、按鈕變回「連接」：照做再按一次
        allowEverything(in: munea, name: "2-munea-health-sheet") {
            let again = self.web(["Connect", "連接"])
            if again.exists { again.tap() }
        }
        XCTAssertNotNil(waitWeb(["Disconnect", "解除連接"], timeout: 40), "連接之後按鈕沒有變成「解除連接」")
        shot("3-connected")

        munea.terminate()          // 關掉重開：連接要記得住
        munea.launch()
        tapWeb(["Status", "狀態"], timeout: 90)
        expect(["3,456", "71", "128", "79", "7.5"], step: "4-status-first")

        seed(second: true)         // 手錶晚一點又同步一次，切回沐寧數字要跟上
        munea.activate()
        expect(["4,000", "76"], step: "5-status-second")
    }

    // MARK: 步驟

    private func seed(second: Bool) {
        seeder.launchArguments = second ? ["second"] : []
        seeder.launch()
        let state = seeder.staticTexts["seed-state"]
        if !second { allowEverything(in: seeder, name: "0-seeder-health-sheet") }
        let done = NSPredicate(format: "label BEGINSWITH 'SEED DONE' OR label BEGINSWITH 'SEED FAILED'")
        expectation(for: done, evaluatedWith: state)
        waitForExpectations(timeout: 40)
        XCTAssertEqual(state.label, "SEED DONE")
    }

    /// 第一次打開沐寧。模擬器剛開機時，顯示網頁的那支系統程式可能一分多鐘才起來（第六次實驗就是空白一片）：
    /// 先等，還是空白就關掉重開一次，兩次都空白才算打不開。花了幾秒一律印出來，沐寧自己變慢也看得到。
    private func openMunea() {
        let firstPage = ["Get started", "開始使用", "Next", "下一步", "Agree and start", "同意，開始使用"]
        for round in 1...2 {
            munea.launch()
            let start = Date()
            while Date().timeIntervalSince(start) < 120 {
                if web(firstPage).exists {
                    print("HEALTH-CHECK Munea first page after \(Int(Date().timeIntervalSince(start)))s (open \(round))")
                    return
                }
                sleep(1)
            }
            print("HEALTH-CHECK WARN Munea still blank after 120s (open \(round))")
            shot("munea-blank-\(round)")
            munea.terminate()
        }
        XCTFail("沐寧打開兩次都是空白")
    }

    private func passIntroAndConsent() {
        for _ in 0..<12 {
            if web(["Agree and start", "同意，開始使用"]).exists { break }
            for labels in [["Get started", "開始使用"], ["Next", "下一步"]] where web(labels).exists && web(labels).isHittable {
                web(labels).tap()
                break
            }
            sleep(2)
        }
        shot("1-consent")
        tapWeb(["Agree and start", "同意，開始使用"], timeout: 30)
        sleep(3)
    }

    private func openConnectPage() {
        tapWeb(["Settings", "設定"], timeout: 40)
        sleep(1)
        let row = munea.webViews.staticTexts.matching(NSPredicate(format: "label IN %@", ["Apple Health", "Apple 健康"])).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "設定頁找不到 Apple 健康\n\(munea.debugDescription)")
        row.tap()
        // 沒翻到連接頁就再點一次（列剛好被下方分頁列蓋住時，第一下會點空）
        let title = munea.webViews.staticTexts.matching(NSPredicate(format: "label IN %@", ["Connect a device", "Connect devices", "Connect device", "連接裝置"])).firstMatch
        if !title.waitForExistence(timeout: 5) {
            munea.webViews.firstMatch.swipeUp()
            sleep(1)
            if row.exists && row.isHittable { row.tap() }
        }
        sleep(1)
    }

    /// 系統的健康授權畫面：先「全部打開」，再按最底下那顆送出。
    /// iOS 27 起跟以前不同：全開叫「Select All N Topics」；送出那顆要滑到底才有；只讀不寫的 App 那顆寫「Continue」，
    /// 按下去還有第二頁問「只給最近 30 天，還是全部」，選了「Allow」才會亮。所以送出一律認代號，不認字。
    private func allowEverything(in app: XCUIApplication, name: String, askAgain: (() -> Void)? = nil) {
        let hosts = [app, XCUIApplication(bundleIdentifier: "com.apple.HealthPrivacyService"), XCUIApplication(bundleIdentifier: "com.apple.springboard")]
        let selectAll = NSPredicate(format: "identifier == 'UIA.Health.AuthSheet.AllCategoryButton' OR label BEGINSWITH 'Select All' OR label IN %@",
                                    ["Turn On All", "Turn on All", "全部開啟", "開啟所有類別", "打開所有類別"])
        var all = find(selectAll, in: hosts, timeout: askAgain == nil ? 150 : 60)
        if all == nil, let askAgain {
            shot(name + "-missing")
            askAgain()
            all = find(selectAll, in: hosts, timeout: 60)
        }
        shot(name)
        guard let all else { return XCTFail("沒看到健康授權畫面\n\(app.debugDescription)") }
        all.tap()
        sleep(1)
        shot(name + "-on")
        let submit = NSPredicate(format: "identifier == 'UIA.Health.Allow.Button' OR label IN %@", ["Allow", "允許", "Continue", "繼續"])
        let wholeHistory = NSPredicate(format: "label BEGINSWITH 'All Recorded Data' OR label BEGINSWITH '所有'")
        let sheet = NSPredicate(format: "identifier BEGINSWITH 'UIA.Health.A' OR identifier == 'UIA.Health.DoNotAllow.Button' OR label BEGINSWITH 'All Recorded Data'")
        for step in 0..<10 {
            if let whole = find(wholeHistory, in: hosts, timeout: 1) {
                whole.tap()
                sleep(1)
                shot(name + "-history-\(step)")
            }
            if let button = find(submit, in: hosts, timeout: 2), button.isEnabled {
                shot(name + "-allow-\(step)")
                button.tap()
                sleep(3)
                if find(sheet, in: hosts, timeout: 1, needsHit: false) == nil { return }
                continue
            }
            let list = app.tables.firstMatch
            if list.exists { list.swipeUp() } else { app.swipeUp() }
            sleep(1)
        }
        shot(name + "-stuck")
        printScreen("授權畫面關不掉", in: app)
        XCTFail("授權畫面關不掉，或找不到送出那顆鈕\n\(app.debugDescription)")
    }

    private func expect(_ numbers: [String], step: String) {
        var missing = numbers
        let end = Date().addingTimeInterval(60)
        while !missing.isEmpty && Date() < end {
            // 一格可能是「128/79」連在一起，用包含比對；數字前後不能再接數字，免得 71 對到 171
            let labels = munea.webViews.staticTexts.allElementsBoundByIndex.compactMap { $0.exists ? $0.label : nil }
            missing = numbers.filter { number in
                let pattern = "(?<![0-9.,])" + NSRegularExpression.escapedPattern(for: number) + "(?![0-9])"
                return !labels.contains { $0.range(of: pattern, options: .regularExpression) != nil }
            }
            if !missing.isEmpty { sleep(3) }
        }
        shot(step)
        if !missing.isEmpty { printScreen("\(step) 少了 \(missing)") }
        XCTAssertTrue(missing.isEmpty, "\(step) 畫面上沒有這些數字：\(missing)")
        print("HEALTH-CHECK \(step) shows \(numbers)")
    }

    // MARK: 小工具

    /// 網頁裡的按鈕。帶 aria-pressed 的（連接／解除連接）系統不一定當成按鈕，所以依序找：按鈕、開關、最後是那幾個字本身
    private func web(_ labels: [String]) -> XCUIElement {
        let match = NSPredicate(format: "label IN %@", labels)
        let page = munea.webViews
        let button = page.buttons.matching(match).firstMatch
        if button.exists { return button }
        let toggle = page.switches.matching(match).firstMatch
        if toggle.exists { return toggle }
        return page.staticTexts.matching(match).firstMatch
    }

    private func waitWeb(_ labels: [String], timeout: TimeInterval) -> XCUIElement? {
        let end = Date().addingTimeInterval(timeout)
        repeat {
            let element = web(labels)
            if element.exists { return element }
            sleep(1)
        } while Date() < end
        shot("missing-" + labels[0])
        printScreen("找不到 \(labels)")
        return nil
    }

    private func tapWeb(_ labels: [String], timeout: TimeInterval) {
        guard let button = waitWeb(labels, timeout: timeout) else {
            return XCTFail("找不到按鈕 \(labels)")
        }
        button.tap()
    }

    private func find(_ match: NSPredicate, in apps: [XCUIApplication], timeout: TimeInterval, needsHit: Bool = true) -> XCUIElement? {
        let end = Date().addingTimeInterval(timeout)
        repeat {
            for app in apps where app.state != .notRunning && app.state != .unknown {
                for query in [app.buttons, app.cells, app.staticTexts] {
                    let element = query.matching(match).firstMatch
                    // 還沒滑到的列，系統給的位置是貼在最左邊的假位置，點下去會點到別的東西
                    if element.exists && (!needsHit || (element.isHittable && element.frame.minX > 4)) { return element }
                }
            }
            dismissNotificationPrompt()
            sleep(1)
        } while Date() < end
        return nil
    }

    /// 「健康」或沐寧要求傳通知的系統詢問會蓋在授權畫面上，底下的按鈕就點不到（第六次實驗第一輪）
    private func dismissNotificationPrompt() {
        let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
        guard alert.exists, alert.label.contains("Notifications") || alert.label.contains("通知") else { return }
        let no = alert.buttons.matching(NSPredicate(format: "label IN %@", ["Don't Allow", "Don\u{2019}t Allow", "不允許"])).firstMatch
        if no.exists {
            print("HEALTH-CHECK dismissed: \(alert.label)")
            no.tap()
        }
    }

    /// 把畫面上看得到的字印進紀錄：截圖傳不上來時，光看紀錄也知道停在哪一頁（數字全是假的）
    private func printScreen(_ why: String, in app: XCUIApplication? = nil) {
        print("HEALTH-CHECK \(why)，畫面上有：")
        for line in (app ?? munea).debugDescription.split(separator: "\n") where line.contains("label: '") {
            let text = line.trimmingCharacters(in: .whitespaces)
            print("HEALTH-CHECK   " + (text.components(separatedBy: ", 0x").first ?? "") + " " + (text.components(separatedBy: "label: ").last ?? ""))
        }
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
