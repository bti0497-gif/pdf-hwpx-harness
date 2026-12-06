param([ValidateSet('ko','en-US')][string]$Language = 'ko')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.DataWriter,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() |
    Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1' } | Select-Object -First 1

function Wait-OcrOperation($operation, [Type]$type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
    $task.GetAwaiter().GetResult()
}

$engine = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]::TryCreateFromLanguage(
    [Windows.Globalization.Language]::new($Language))
if (!$engine) {
    [Console]::WriteLine('{"ready":false}')
    exit 0
}

function Read-ReportOcr([byte[]]$image) {
    $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
    try {
        $writer = [Windows.Storage.Streams.DataWriter]::new($stream)
        try {
            $writer.WriteBytes($image)
            $null = Wait-OcrOperation ($writer.StoreAsync()) ([uint32])
            $null = $writer.DetachStream()
        } finally { $writer.Dispose() }

        $stream.Seek(0)
        $decoder = Wait-OcrOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Wait-OcrOperation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        try {
            $result = Wait-OcrOperation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
            foreach ($line in $result.Lines) {
                foreach ($word in $line.Words) {
                    $box = $word.BoundingRect
                    @{ text = $word.Text; bbox = @($box.X, $box.Y, ($box.X + $box.Width), ($box.Y + $box.Height)) }
                }
            }
        } finally { $bitmap.Dispose() }
    } finally { $stream.Dispose() }
}

[Console]::WriteLine('{"ready":true}')
while ($null -ne ($encoded = [Console]::ReadLine())) {
    try {
        if ($encoded.Length -gt 48MB) { throw 'OCR image exceeds the local read limit.' }
        $words = @(Read-ReportOcr ([Convert]::FromBase64String($encoded)))
        [Console]::WriteLine((@{ words = $words } | ConvertTo-Json -Depth 6 -Compress))
    } catch {
        [Console]::WriteLine('{"ok":false}')
    }
}
