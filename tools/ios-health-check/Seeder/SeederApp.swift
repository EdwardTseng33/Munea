import HealthKit
import SwiftUI

// 假手錶：把固定數字寫進「健康」。結果寫在畫面上，測試讀那一行字判斷成敗。
@main
struct SeederApp: App {
    var body: some Scene {
        WindowGroup { SeederView() }
    }
}

struct SeederView: View {
    @State private var state = "SEED WORKING"

    var body: some View {
        Text(state)
            .accessibilityIdentifier("seed-state")
            .task {
                do {
                    try await Seeder.write(second: ProcessInfo.processInfo.arguments.contains("second"))
                    state = "SEED DONE"
                } catch {
                    state = "SEED FAILED \(error)"
                }
            }
    }
}

enum Seeder {
    struct TooEarly: Error { let message = "less than 45 minutes after midnight, samples would fall on yesterday" }

    static func write(second: Bool) async throws {
        let store = HKHealthStore()
        let steps = HKQuantityType(.stepCount)
        let heart = HKQuantityType(.heartRate)
        let oxygen = HKQuantityType(.oxygenSaturation)
        let systolic = HKQuantityType(.bloodPressureSystolic)
        let diastolic = HKQuantityType(.bloodPressureDiastolic)
        let sleep = HKCategoryType(.sleepAnalysis)
        // 模擬器剛開機時健康服務還沒醒，授權會直接回「逾時」、畫面根本沒跳出來：隔幾秒再要一次
        for attempt in 1... {
            do {
                try await store.requestAuthorization(toShare: [steps, heart, oxygen, systolic, diastolic, sleep], read: [])
                break
            } catch {
                if attempt >= 4 { throw error }
                try await Task.sleep(nanoseconds: 3_000_000_000)
            }
        }

        let now = Date()
        guard now.timeIntervalSince(Calendar.current.startOfDay(for: now)) > 45 * 60 else { throw TooEarly() }
        func ago(_ minutes: Double) -> Date { now.addingTimeInterval(-minutes * 60) }
        func sample(_ type: HKQuantityType, _ unit: HKUnit, _ value: Double, from: Date, to: Date) -> HKQuantitySample {
            HKQuantitySample(type: type, quantity: HKQuantity(unit: unit, doubleValue: value), start: from, end: to)
        }
        let perMinute = HKUnit.count().unitDivided(by: .minute())

        if second {
            // 手錶晚一點又同步一次：步數累加、心率換成新的
            try await store.save([
                sample(steps, .count(), 544, from: ago(8), to: ago(2)),
                sample(heart, perMinute, 76, from: ago(1), to: ago(1)),
            ])
            return
        }
        let mmHg = HKUnit.millimeterOfMercury()
        let pressure = HKCorrelation(
            type: HKCorrelationType(.bloodPressure), start: ago(20), end: ago(20),
            objects: [
                sample(systolic, mmHg, 128, from: ago(20), to: ago(20)),
                sample(diastolic, mmHg, 79, from: ago(20), to: ago(20)),
            ])
        try await store.save([
            sample(steps, .count(), 3456, from: ago(40), to: ago(20)),
            sample(heart, perMinute, 71, from: ago(20), to: ago(20)),
            sample(oxygen, .percent(), 0.97, from: ago(20), to: ago(20)),
            pressure,
            // 7.5 小時，整段都在過去 24 小時內
            HKCategorySample(type: sleep, value: HKCategoryValueSleepAnalysis.asleepCore.rawValue, start: ago(600), end: ago(150)),
        ])
    }
}
