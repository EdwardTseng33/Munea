# B3 真機 100 輪量測：讓 Windows 電腦用中文語音對著 iPhone 一句一句講。
# 用法：powershell -ExecutionPolicy Bypass -File b3-auto-talk-windows.ps1 [-Gap 15]
# 做法：iPhone 開沐寧 → 按通話 → 等寧寧打完招呼 → 執行這支。電腦喇叭靠近 iPhone 約 30 公分。
param([int]$Gap = 15)
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$zh = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like 'zh-*' } | Select-Object -First 1
if ($zh) { $s.SelectVoice($zh.VoiceInfo.Name) } else { Write-Host '找不到中文語音，請到 設定 > 時間與語言 > 語音 加裝「中文（台灣）」' }
$n = 0
Get-Content -Encoding UTF8 (Join-Path $PSScriptRoot 'sentences-zh-TW.txt') | Where-Object { $_.Trim() } | ForEach-Object {
  $n++
  Write-Host ("{0} 第 {1} 句：{2}" -f (Get-Date -Format HH:mm:ss), $n, $_)
  $s.Speak($_)
  Start-Sleep -Seconds $Gap
}
Write-Host "這通講完 $n 句。請在 iPhone 上掛斷，等 10 秒再撥下一通。"
[console]::beep(880, 400)
