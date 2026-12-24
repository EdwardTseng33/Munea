package net.munea.app

import java.time.Duration
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HealthMathTest {
    private fun at(time: String): Instant = Instant.parse("2026-12-22T$time:00Z")
    private fun span(start: String, end: String) = HealthMath.Span(at(start), at(end))

    @Test
    fun overlappingRecordsOfTheSameNightCountOnce() {
        // 手錶 01:00–06:00、手機 02:00–07:00：同一覺，是 6 小時不是 10 小時
        val total = HealthMath.total(listOf(span("02:00", "07:00"), span("01:00", "06:00")))
        assertEquals(Duration.ofHours(6), total)
    }

    @Test
    fun separateSpansAreAdded() {
        // 中間醒來一小時
        assertEquals(Duration.ofHours(5), HealthMath.total(listOf(span("01:00", "03:00"), span("04:00", "07:00"))))
        // 頭尾剛好接在一起
        assertEquals(Duration.ofHours(4), HealthMath.total(listOf(span("01:00", "03:00"), span("03:00", "05:00"))))
    }

    @Test
    fun onlyTheRequestedWindowCounts() {
        val spans = listOf(span("01:00", "05:00"))
        assertEquals(Duration.ofHours(2), HealthMath.total(spans, at("03:00"), at("12:00")))
        assertEquals(Duration.ZERO, HealthMath.total(spans, at("06:00"), at("12:00")))
    }

    @Test
    fun hoursKeepOneDecimalAndNoSleepIsNotZero() {
        assertEquals(6.8, HealthMath.hours(Duration.ofMinutes(405))!!, 0.0)
        assertNull(HealthMath.hours(Duration.ZERO))
        assertNull(HealthMath.hours(HealthMath.total(emptyList())))
    }
}
