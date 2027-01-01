package net.munea.app

import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.activity.result.ActivityResultLauncher
import androidx.annotation.RequiresApi
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.BloodPressureRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.OxygenSaturationRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.request.AggregateGroupByPeriodRequest
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.Period
import java.time.ZoneId
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.roundToInt
import kotlin.reflect.KClass
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * 沐寧 · Android 健康資料（Google 的「健康資料同步」Health Connect）· 2026-12-22
 *
 * 外掛名稱、方法、回傳欄位都跟 iPhone 那支（ios/App/App/HealthPlugin.swift）一樣，網頁層 health.js 兩邊共用：
 *   isAvailable()           → 這支手機有沒有健康資料可讀
 *   requestAuthorization()  → 跳系統的授權畫面（只要讀取）
 *   getSummary()            → 今天步數＋最近 7 天內最新一筆心率／血氧／血壓＋近 24 小時睡眠
 *   getHistory(days)        → 逐日摘要
 *   openHealthApp()         → 打開沐寧在「健康資料同步」裡的權限頁；手機沒裝就帶去 Play 商店
 *
 * 手錶、手環、血壓計不直接連沐寧：它們自己的 App 把資料交給「健康資料同步」，沐寧從那裡讀。
 *
 * 只讀不寫。這支本身不上傳也不寫紀錄（log），錯誤只回報「哪一項、哪一類錯」，不帶任何數值。
 * Android 9 以下沒有這個平台，MainActivity 不會登記這支外掛，網頁層就把入口收起來。
 */
@RequiresApi(Build.VERSION_CODES.P)
@CapacitorPlugin(name = "Health")
class HealthPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var permissionLauncher: ActivityResultLauncher<Set<String>>? = null
    private var pendingCall: PluginCall? = null

    /** 已經過完的日子，當天最後一筆心率不會再變。心率筆數多，記下來就不用每次回到前景都重讀 30 天。 */
    private val finishedDayHeartRate = ConcurrentHashMap<LocalDate, Int>()

    override fun load() {
        permissionLauncher = bridge.registerForActivityResult(
            PermissionController.createRequestPermissionResultContract()
        ) { granted ->
            val call = pendingCall
            pendingCall = null
            call?.resolve(authorizationResult(granted, asked = true))
        }
    }

    override fun handleOnDestroy() {
        scope.cancel()
        super.handleOnDestroy()
    }

    @PluginMethod
    fun isAvailable(call: PluginCall) {
        call.resolve(availability())
    }

    @PluginMethod
    fun requestAuthorization(call: PluginCall) {
        val state = availability()
        if (state.optBoolean("available") != true) {
            call.resolve(state)
            return
        }
        run(call) {
            val granted = client().permissionController.getGrantedPermissions()
            if (granted.containsAll(READ_PERMISSIONS)) {
                call.resolve(authorizationResult(granted, asked = false))
                return@run
            }
            activity.runOnUiThread {
                pendingCall?.reject("superseded")
                pendingCall = call
                try {
                    permissionLauncher!!.launch(READ_PERMISSIONS)
                } catch (e: Exception) {
                    pendingCall = null
                    call.reject(e.javaClass.simpleName)
                }
            }
        }
    }

    @PluginMethod
    fun openHealthApp(call: PluginCall) {
        val candidates = mutableListOf<Intent>()
        if (sdkStatus() == HealthConnectClient.SDK_AVAILABLE) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                candidates += Intent("android.health.connect.action.MANAGE_HEALTH_PERMISSIONS")
                    .putExtra(Intent.EXTRA_PACKAGE_NAME, context.packageName)
            }
            candidates += Intent(HealthConnectClient.ACTION_HEALTH_CONNECT_SETTINGS)
        } else {
            candidates += Intent(
                Intent.ACTION_VIEW,
                Uri.parse("market://details?id=$PROVIDER_PACKAGE&url=healthconnect%3A%2F%2Fonboarding")
            ).setPackage("com.android.vending")
            candidates += Intent(
                Intent.ACTION_VIEW,
                Uri.parse("https://play.google.com/store/apps/details?id=$PROVIDER_PACKAGE")
            )
        }
        val opened = candidates.any { intent ->
            try {
                activity.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                true
            } catch (e: Exception) {
                false
            }
        }
        call.resolve(JSObject().put("opened", opened))
    }

    @PluginMethod
    fun getSummary(call: PluginCall) {
        val state = availability()
        if (state.optBoolean("available") != true) {
            call.resolve(state)
            return
        }
        run(call) {
            val client = client()
            val granted = client.permissionController.getGrantedPermissions()
            val now = Instant.now()
            val zone = ZoneId.systemDefault()
            val result = JSObject().put("available", true)
            val fields = JSArray()
            val errors = JSArray()

            fun put(field: String, value: Any?) {
                if (value == null) return
                result.put(field, value)
                fields.put(field)
            }
            // 沒授權的項目跳過；讀失敗的記下是哪一項、哪一類錯，畫面才分得出「沒資料」跟「讀失敗」。
            suspend fun <T> read(name: String, type: KClass<out Record>, block: suspend () -> T?): T? {
                if (HealthPermission.getReadPermission(type) !in granted) return null
                return try {
                    block()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    errors.put("$name: ${e.javaClass.simpleName}")
                    null
                }
            }

            // 手機和手錶同時記步時，彙總會照使用者排的優先順序去掉重複，不可以自己把每一筆相加
            put("steps", read("steps", StepsRecord::class) {
                val midnight = LocalDate.now(zone).atStartOfDay(zone).toInstant()
                client.aggregate(
                    AggregateRequest(setOf(StepsRecord.COUNT_TOTAL), TimeRangeFilter.between(midnight, now))
                )[StepsRecord.COUNT_TOTAL]?.toInt()
            })
            // 畫面把這些值標成「今天」，所以跟 iPhone 一樣只認最近 7 天內的，不拿幾個月前的舊紀錄充數
            val recent = TimeRangeFilter.between(now.minus(Duration.ofDays(7)), now)
            put("hr", read("hr", HeartRateRecord::class) {
                latest(client, HeartRateRecord::class, recent)?.let(::lastBeat)
            })
            put("spo2", read("spo2", OxygenSaturationRecord::class) {
                latest(client, OxygenSaturationRecord::class, recent)?.percentage?.value?.roundToInt()
            })
            // 收縮壓、舒張壓取同一次量測，不會一個新一個舊
            val pressure = read("bp", BloodPressureRecord::class) { latest(client, BloodPressureRecord::class, recent) }
            put("bpSys", pressure?.systolic?.inMillimetersOfMercury?.roundToInt())
            put("bpDia", pressure?.diastolic?.inMillimetersOfMercury?.roundToInt())
            put("sleepHours", read("sleep", SleepSessionRecord::class) {
                val dayAgo = now.minus(Duration.ofDays(1))
                // 多往前拿一天，跨過起點的那一覺才不會整段漏掉；算的時候再切齊 24 小時
                val spans = all(client, SleepSessionRecord::class, TimeRangeFilter.between(now.minus(Duration.ofDays(2)), now))
                    .flatMap(::asleepSpans)
                HealthMath.hours(HealthMath.total(spans, dayAgo, now))
            })

            result.put("fields", fields)
            result.put("errors", errors)
            result.put("readAt", now.toEpochMilli())
            call.resolve(result)
        }
    }

    @PluginMethod
    fun getHistory(call: PluginCall) {
        val state = availability()
        if (state.optBoolean("available") != true) {
            call.resolve(state.put("days", JSArray()))
            return
        }
        // 沒有另外申請「歷史資料」權限時，平台只給授權前 30 天內的資料，再往前要會直接失敗
        val rangeDays = (call.getInt("days") ?: MAX_HISTORY_DAYS).coerceIn(1, MAX_HISTORY_DAYS)
        run(call) {
            val client = client()
            val granted = client.permissionController.getGrantedPermissions()
            val zone = ZoneId.systemDefault()
            val now = LocalDateTime.now(zone)
            val firstDay = now.toLocalDate().minusDays((rangeDays - 1).toLong())
            val range = TimeRangeFilter.between(firstDay.atStartOfDay(), now)
            val daily = sortedMapOf<LocalDate, JSObject>()

            fun put(day: LocalDate, field: String, value: Any?) {
                if (value == null || day.isBefore(firstDay)) return
                daily.getOrPut(day) { JSObject().put("date", day.toString()) }.put(field, value)
            }
            suspend fun read(type: KClass<out Record>, block: suspend () -> Unit) {
                if (HealthPermission.getReadPermission(type) !in granted) return
                try {
                    block()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    // 歷史是補充資料：某一項讀不到就少那一項，今天的摘要那邊會回報錯誤
                }
            }

            read(StepsRecord::class) {
                client.aggregateGroupByPeriod(
                    AggregateGroupByPeriodRequest(setOf(StepsRecord.COUNT_TOTAL), range, Period.ofDays(1))
                ).forEach { put(it.startTime.toLocalDate(), "steps", it.result[StepsRecord.COUNT_TOTAL]?.toInt()) }
            }
            read(HeartRateRecord::class) {
                var day = firstDay
                while (!day.isAfter(now.toLocalDate())) {
                    val today = day
                    val end = if (today == now.toLocalDate()) now else today.plusDays(1).atStartOfDay()
                    val value = finishedDayHeartRate[today] ?: latest(
                        client, HeartRateRecord::class, TimeRangeFilter.between(today.atStartOfDay(), end)
                    )?.let(::lastBeat)
                    // 昨天的先不記：手錶常常隔天早上才把昨晚的資料補進來
                    if (value != null && today.isBefore(now.toLocalDate().minusDays(1))) finishedDayHeartRate[today] = value
                    put(today, "hr", value)
                    day = day.plusDays(1)
                }
            }
            read(OxygenSaturationRecord::class) {
                all(client, OxygenSaturationRecord::class, range).forEach {
                    put(it.time.atZone(zone).toLocalDate(), "spo2", it.percentage.value.roundToInt())
                }
            }
            read(BloodPressureRecord::class) {
                all(client, BloodPressureRecord::class, range).forEach {
                    val day = it.time.atZone(zone).toLocalDate()
                    put(day, "bpSys", it.systolic.inMillimetersOfMercury.roundToInt())
                    put(day, "bpDia", it.diastolic.inMillimetersOfMercury.roundToInt())
                }
            }
            read(SleepSessionRecord::class) {
                // 一覺算在醒來那一天
                all(client, SleepSessionRecord::class, range)
                    .groupBy { it.endTime.atZone(zone).toLocalDate() }
                    .forEach { (day, sessions) ->
                        put(day, "sleepHours", HealthMath.hours(HealthMath.total(sessions.flatMap(::asleepSpans))))
                    }
            }

            val days = JSArray()
            daily.values.forEach { days.put(it) }
            call.resolve(JSObject().put("available", true).put("rangeDays", rangeDays).put("days", days))
        }
    }

    private fun run(call: PluginCall, block: suspend () -> Unit) {
        scope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                call.reject(e.javaClass.simpleName)
            }
        }
    }

    private fun client() = HealthConnectClient.getOrCreate(context)

    private fun sdkStatus() = HealthConnectClient.getSdkStatus(context)

    private fun availability(): JSObject = when (sdkStatus()) {
        HealthConnectClient.SDK_AVAILABLE -> JSObject().put("available", true)
        // Android 13 以前這個平台是一支要另外裝的 App
        HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED ->
            JSObject().put("available", false).put("reason", "install")
        else -> JSObject().put("available", false).put("reason", "unsupported")
    }

    private fun authorizationResult(granted: Set<String>, asked: Boolean): JSObject =
        JSObject()
            .put("available", true)
            .put("granted", granted.any { it in READ_PERMISSIONS })
            .put("grantedCount", granted.count { it in READ_PERMISSIONS })
            .put("asked", asked)

    private suspend fun <T : Record> latest(client: HealthConnectClient, type: KClass<T>, range: TimeRangeFilter): T? =
        client.readRecords(ReadRecordsRequest(type, range, ascendingOrder = false, pageSize = 1)).records.firstOrNull()

    private suspend fun <T : Record> all(client: HealthConnectClient, type: KClass<T>, range: TimeRangeFilter): List<T> {
        val records = mutableListOf<T>()
        var token: String? = null
        var pages = 0
        do {
            val page = client.readRecords(ReadRecordsRequest(type, range, pageSize = PAGE_SIZE, pageToken = token))
            records += page.records
            token = page.pageToken
            pages += 1
        } while (token != null && pages < MAX_PAGES)
        return records
    }

    private fun lastBeat(record: HeartRateRecord): Int? =
        record.samples.maxByOrNull { it.time }?.beatsPerMinute?.toInt()

    /** 有分段的只算睡著的段落；沒分段的（有些手環只給頭尾）整段都算。 */
    private fun asleepSpans(session: SleepSessionRecord): List<HealthMath.Span> =
        if (session.stages.isEmpty()) listOf(HealthMath.Span(session.startTime, session.endTime))
        else session.stages.filter { it.stage !in AWAKE_STAGES }.map { HealthMath.Span(it.startTime, it.endTime) }

    private companion object {
        const val PROVIDER_PACKAGE = "com.google.android.apps.healthdata"
        const val MAX_HISTORY_DAYS = 30
        const val PAGE_SIZE = 1000
        const val MAX_PAGES = 10

        val READ_PERMISSIONS = setOf(
            HealthPermission.getReadPermission(StepsRecord::class),
            HealthPermission.getReadPermission(HeartRateRecord::class),
            HealthPermission.getReadPermission(OxygenSaturationRecord::class),
            HealthPermission.getReadPermission(BloodPressureRecord::class),
            HealthPermission.getReadPermission(SleepSessionRecord::class),
        )
        val AWAKE_STAGES = setOf(
            SleepSessionRecord.STAGE_TYPE_AWAKE,
            SleepSessionRecord.STAGE_TYPE_AWAKE_IN_BED,
            SleepSessionRecord.STAGE_TYPE_OUT_OF_BED,
        )
    }
}
