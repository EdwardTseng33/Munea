"""開場三頁拍照工具：空白要判不過、拍太早要等、換頁前不能把上一頁當成新的一頁。"""
import importlib.util
import struct
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('cap', Path(__file__).with_name('android-capture-onboarding.py'))
cap = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cap)


def screen(seed, header=16, width=240, height=480):
    """seed=None＝整片同色；有數字＝中間畫了圖。"""
    pixels = bytearray(b'\xf7\xf7\xf3\xff' * (width * height))
    if seed is not None:
        for y in range(180, 340):
            for x in range(40, 200):
                at = (y * width + x) * 4
                pixels[at:at + 3] = bytes(((x // 10 * 16 + seed) % 256, (y // 10 * 16) % 256, seed % 256))
    return struct.pack('<IIII', width, height, 1, 1)[:header] + bytes(pixels)


def run(frames, previous=None, timeout=10):
    feed, now = iter(frames), [0.0]
    last = [None]

    def grab():
        last[0] = next(feed, last[0])
        return cap.art_region(last[0])

    return cap.wait_for_page(previous, timeout, grab, clock=lambda: now[0],
                             pause=lambda s: now.__setitem__(0, now[0] + s))


class CaptureOnboardingTest(unittest.TestCase):
    def test_blank_page_never_passes(self):
        self.assertIsNone(run([screen(None)]))

    def test_waits_until_art_shows_up_and_settles(self):
        self.assertEqual(run([screen(None), screen(3), screen(9), screen(9)]), cap.art_region(screen(9)))

    def test_previous_page_is_not_mistaken_for_the_new_one(self):
        self.assertIsNone(run([screen(9)], previous=cap.art_region(screen(9))))

    def test_both_screencap_header_sizes_are_read(self):
        self.assertEqual(cap.art_region(screen(9, header=12)), cap.art_region(screen(9)))

    def test_garbage_is_not_a_page(self):
        self.assertEqual(cap.art_region(b'error: no devices'), ())


if __name__ == '__main__':
    unittest.main()
