package net.munea.app

import java.time.Duration
import java.time.Instant
import kotlin.math.roundToInt

/** 睡眠時數的計算。跟手機平台無關，所以獨立出來，可以直接用單元測試驗。 */
internal object HealthMath {
    data class Span(val start: Instant, val end: Instant)

    /**
     * 睡著的總時間。手錶和手機常常各記一份同一覺，重疊的部分只算一次。
     * 給了 from／to 就只算落在這段時間裡的。
     */
    fun total(spans: List<Span>, from: Instant? = null, to: Instant? = null): Duration {
        val clipped = spans
            .map { Span(maxOf(it.start, from ?: it.start), minOf(it.end, to ?: it.end)) }
            .filter { it.end > it.start }
            .sortedBy { it.start }
        var sum = Duration.ZERO
        var open: Span? = null
        for (span in clipped) {
            val current = open
            open = when {
                current == null -> span
                span.start <= current.end -> Span(current.start, maxOf(current.end, span.end))
                else -> {
                    sum += Duration.between(current.start, current.end)
                    span
                }
            }
        }
        open?.let { sum += Duration.between(it.start, it.end) }
        return sum
    }

    /** 換成小時、留一位小數；沒有睡眠就回 null，畫面顯示「—」而不是 0。 */
    fun hours(duration: Duration): Double? {
        val rounded = (duration.toMinutes() / 60.0 * 10).roundToInt() / 10.0
        return if (rounded > 0) rounded else null
    }
}
