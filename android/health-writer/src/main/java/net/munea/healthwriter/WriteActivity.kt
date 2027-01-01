package net.munea.healthwriter

import android.app.Activity
import android.os.Bundle
import android.util.Log
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.records.BloodPressureRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.OxygenSaturationRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.metadata.Device
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.units.Percentage
import androidx.health.connect.client.units.Pressure
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/**
 * 假手錶：`adb shell am start -W -n net.munea.healthwriter/.WriteActivity --es set first`
 * 寫完在 logcat 印一行「HealthWriter: OK <set>」或「HealthWriter: FAIL …」。數字都是編的固定值，不是任何人的資料。
 *
 * first  ：今天 3456 步、心率 64→71、血氧 97、血壓 128/79、睡覺 8 小時（中間醒來半小時）；昨天另有一組
 * second ：手錶晚一點又同步了一次：今天再加 500 步、最新心率 82
 */
class WriteActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val set = intent.getStringExtra("set") ?: return finish()
        // 系統設定一變（剛開機時常有），Android 會把這個畫面重建一次、onCreate 再跑一遍。
        // 2026-12-23 就這樣寫了兩份、時間差 1.3 秒，去重後步數多出 2 步。同一組只寫一次。
        if (!written.add(set)) return finish()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                HealthConnectClient.getOrCreate(this@WriteActivity)
                    .insertRecords(if (set == "second") second() else first())
                Log.i(TAG, "OK $set")
            } catch (e: Exception) {
                Log.e(TAG, "FAIL $set ${e.javaClass.simpleName}: ${e.message}")
            }
            finish()
        }
    }

    private val zone = ZoneId.systemDefault()
    private val now = Instant.now()
    private val midnight = LocalDate.now(zone).atStartOfDay(zone).toInstant()
    private val watch get() = Metadata.autoRecorded(Device(type = Device.TYPE_WATCH, manufacturer = "Munea", model = "Test Watch"))

    private fun first(): List<Record> {
        val yesterday = midnight.minus(Duration.ofHours(6)) // 昨天傍晚六點
        // 醒來的時間算在一小時前：從現在往回推，不管雲端機器幾點跑都落在「近 24 小時」裡
        val woke = now.minus(Duration.ofHours(1))
        val slept = woke.minus(Duration.ofHours(8))
        val awakeFrom = slept.plus(Duration.ofHours(4))
        val awakeTo = awakeFrom.plus(Duration.ofMinutes(30))
        return listOf<Record>(
            steps(maxOf(midnight, now.minus(Duration.ofMinutes(50))), now.minus(Duration.ofMinutes(20)), 3456),
            heart(now.minus(Duration.ofMinutes(40)), 64, 71),
            OxygenSaturationRecord(time = now.minus(Duration.ofMinutes(35)), zoneOffset = null, percentage = Percentage(97.0), metadata = watch),
            pressure(now.minus(Duration.ofMinutes(30)), 128.0, 79.0),
            // 手錶那份：8 小時裡醒來半小時，睡著 7.5 小時
            SleepSessionRecord(
                startTime = slept, startZoneOffset = null, endTime = woke, endZoneOffset = null, metadata = watch,
                stages = listOf(
                    SleepSessionRecord.Stage(slept, awakeFrom, SleepSessionRecord.STAGE_TYPE_LIGHT),
                    SleepSessionRecord.Stage(awakeFrom, awakeTo, SleepSessionRecord.STAGE_TYPE_AWAKE),
                    SleepSessionRecord.Stage(awakeTo, woke, SleepSessionRecord.STAGE_TYPE_DEEP),
                ),
            ),
            // 昨天：給狀態頁的歷史趨勢
            steps(yesterday, yesterday.plus(Duration.ofMinutes(30)), 2100),
            heart(yesterday, 66, 68),
            pressure(yesterday, 131.0, 82.0),
        )
    }

    private fun second(): List<Record> = listOf<Record>(
        steps(now.minus(Duration.ofMinutes(5)).coerceAtLeast(midnight), now.minusSeconds(5), 500),
        heart(now.minus(Duration.ofMinutes(4)), 80, 82),
    )

    private fun steps(start: Instant, end: Instant, count: Long) =
        StepsRecord(startTime = start, startZoneOffset = null, endTime = end, endZoneOffset = null, count = count, metadata = watch)

    private fun heart(start: Instant, first: Long, last: Long) = HeartRateRecord(
        startTime = start, startZoneOffset = null, endTime = start.plusSeconds(120), endZoneOffset = null,
        samples = listOf(HeartRateRecord.Sample(start, first), HeartRateRecord.Sample(start.plusSeconds(60), last)),
        metadata = watch,
    )

    private fun pressure(time: Instant, systolic: Double, diastolic: Double) = BloodPressureRecord(
        time = time, zoneOffset = null, metadata = watch,
        systolic = Pressure.millimetersOfMercury(systolic), diastolic = Pressure.millimetersOfMercury(diastolic),
    )

    private companion object {
        const val TAG = "HealthWriter"
        val written = mutableSetOf<String>()
    }
}
