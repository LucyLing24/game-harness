$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$target = Join-Path $projectRoot ".env"
$secureKey = Read-Host "DeepSeek API Key" -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)

try {
    $apiKey = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    if ([string]::IsNullOrWhiteSpace($apiKey)) {
        throw "API Key cannot be empty."
    }

    $baseUrl = Read-Host "Base URL [https://api.deepseek.com]"
    if ([string]::IsNullOrWhiteSpace($baseUrl)) {
        $baseUrl = "https://api.deepseek.com"
    }

    $model = Read-Host "Model [deepseek-v4-pro]"
    if ([string]::IsNullOrWhiteSpace($model)) {
        $model = "deepseek-v4-pro"
    }

    $lines = @(
        "JUDGE_API_KEY=$apiKey"
        "JUDGE_BASE_URL=$baseUrl"
        "JUDGE_MODEL=$model"
        "JUDGE_TEMPERATURE=0.2"
        "JUDGE_TIMEOUT_SECONDS=90"
    )
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllLines($target, $lines, $encoding)
    Write-Output "Local configuration created: $target"
}
finally {
    if ($pointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    }
    Remove-Variable apiKey -ErrorAction SilentlyContinue
}

