# -*- coding: utf-8 -*-
"""喊錯插話時，讓她把話接著講完（2027-01-01）。

手機覺得有人插話，她就馬上停、剩下的話全部丟掉。正式線 12 月 34 次插話裡有 5 次其實沒有人講話
（咳嗽、電視、她自己的聲音漏回來），最長一次丟掉 7.4 秒：她講到一半沒聲音，他等了一分鐘。

做法：停還是馬上停（真的插話不能慢）。剩下的先留著，Google 收滿一秒安靜、還是沒聽到他講話，
就從那一句的開頭接著講。Google 一聽到人聲、或她開始講新的一句，留著的就丟掉，跟以前一樣。

這裡只有判斷和裁切，不碰連線，方便單獨測。
"""
import os

from voice_echo_guard import frame_rms

BYTES_PER_S = 24000 * 2      # 她的聲音：24k、16 位元、單聲道
WAIT_S = 2.0                 # 停下來之後至少等這麼久（同類產品的慣用值）
QUIET_MS = 1000.0            # Google 要收到這麼久的安靜，才算「它有機會說有人講話、但沒說」
GIVE_UP_S = 6.0              # 一直吵、等不到安靜：放棄，跟以前一樣
MIN_REST_S = 0.6             # 只剩一點點尾巴就不接了
LOOK_BACK_S = 4.0            # 往回找句子開頭，最多找這麼遠
PAUSE_MS, PAUSE_RMS = 120, 260.0
KEEP_S = 90                  # 一輪最多留這麼長


def enabled():
    return os.environ.get("MUNEA_VOICE_RESUME", "1").strip().lower() not in ("0", "false", "no", "off")


def phrase_start(pcm, cut):
    """從 cut 往回找最近一個停頓，回傳停頓後那個字的位置；找不到就從 cut 接。"""
    step = BYTES_PER_S // 50                       # 20 毫秒一格
    need, quiet = PAUSE_MS // 20, 0
    cut -= cut % 2
    pos = cut - step
    floor = max(0, cut - int(LOOK_BACK_S * BYTES_PER_S))
    while pos >= floor:
        if frame_rms(bytes(pcm[pos:pos + step])) < PAUSE_RMS:
            quiet += 1
            if quiet >= need and pos + need * step < cut:
                return pos + need * step
        else:
            quiet = 0
        pos -= step
    return floor if floor == 0 else cut


class VoiceResume:
    def __init__(self):
        self.waiting = False
        self._said = bytearray()
        self._new_turn = True
        self._used = False
        self._cut = 0
        self._stopped_at = 0.0
        self._quiet_ms = 0.0
        self._words = ""

    def sent(self, chunk):
        """她的一塊聲音送出去了。上一輪已經收尾就重新記；等待中有新的聲音＝她在回他了，留著的丟掉。"""
        self.waiting = False
        if self._new_turn:
            self._new_turn = self._used = False
            self._said = bytearray()
        if len(self._said) < KEEP_S * BYTES_PER_S:
            self._said += chunk

    def turn_done(self):
        self._new_turn = True

    def stopped(self, now, playout_head):
        """插話成立、她停了。回傳要不要等等看（同一輪只接一次，免得一直停停接接）。"""
        if not enabled() or self._used or not self._said:
            return False
        unplayed = max(0.0, (playout_head or 0.0) - now)
        self._cut = max(0, len(self._said) - int(unplayed * 24000) * 2)
        self._stopped_at, self._quiet_ms, self._words = now, 0.0, ""
        self.waiting = True
        return True

    def hold(self, chunk):
        """她還在產生、但不能播的聲音。"""
        if self.waiting and len(self._said) < KEEP_S * BYTES_PER_S:
            self._said += chunk

    def hold_words(self, text):
        if self.waiting:
            self._words += text or ""

    def heard_him(self):
        self.waiting = False

    def mic(self, ms, loud):
        """送去 Google 的一格麥克風聲音。"""
        if self.waiting:
            self._quiet_ms = 0.0 if loud else self._quiet_ms + ms

    def due(self, now):
        return self.waiting and now - self._stopped_at >= WAIT_S and self._quiet_ms >= QUIET_MS

    def expired(self, now):
        return self.waiting and now - self._stopped_at >= GIVE_UP_S

    def take(self):
        """拿出剩下的話（從那一句的開頭）和字幕；不值得接就回空的。"""
        self.waiting, self._used, self._new_turn = False, True, False
        rest = b""
        if len(self._said) - self._cut >= MIN_REST_S * BYTES_PER_S:
            rest = bytes(self._said[phrase_start(self._said, self._cut):])
        words, self._words = self._words, ""
        self._said = bytearray()
        return rest, words
