param(
    [Parameter(Mandatory = $true)]
    [uri] $WorkerUrl
)

$ErrorActionPreference = 'Stop'
if (-not $WorkerUrl.IsAbsoluteUri -or $WorkerUrl.Scheme -ne 'https' -or
    $WorkerUrl.AbsolutePath -ne '/' -or $WorkerUrl.UserInfo -or $WorkerUrl.Query -or $WorkerUrl.Fragment) {
    throw 'Supply the HTTPS origin shown in the Cloudflare dashboard.'
}

function Read-MaskedText([string] $Prompt) {
    $value = Read-Host $Prompt -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($value)
    try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
        $value.Dispose()
    }
}

$name = Read-Host 'Owner display name'
$email = Read-Host 'Owner email'
$password = Read-MaskedText 'New owner password (12 or more characters)'
$setupToken = Read-MaskedText 'Temporary ACCOUNT_SETUP_TOKEN'
try {
    $payload = @{ name = $name; email = $email; password = $password } | ConvertTo-Json -Compress
    $url = [uri]::new($WorkerUrl, '/api/setup/account')
    Invoke-RestMethod -Uri $url -Method Post -ContentType 'application/json' -Headers @{ Authorization = "Bearer $setupToken" } -UserAgent 'BudgetApp-OwnerSetup/1.0' -Body ([Text.Encoding]::UTF8.GetBytes($payload)) -MaximumRedirection 0 | Out-Null
    Write-Output 'Owner created. Delete ACCOUNT_SETUP_TOKEN from the Worker, then sign in normally.'
} catch {
    $status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 'unknown' }
    throw "Owner setup failed (HTTP $status). Verify the origin and setup secret; if setup already completed, sign in instead."
} finally {
    Remove-Variable payload, setupToken, password -ErrorAction SilentlyContinue
}
