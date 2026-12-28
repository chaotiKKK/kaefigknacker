param(
  [Parameter(Mandatory = $true, ValueFromRemainingArguments = $true)]
  [string[]]$Paths
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$results = @()
foreach ($p in $Paths) {
  if (-not (Test-Path -LiteralPath $p -PathType Leaf)) {
    throw "Datei nicht gefunden: $p"
  }
  $sig = Get-AuthenticodeSignature -LiteralPath $p
  $subject = $null
  if ($null -ne $sig.SignerCertificate) {
    $subject = $sig.SignerCertificate.Subject
  }
  $results += [pscustomobject]@{
    path    = $p
    status  = [string]$sig.Status
    subject = $subject
  }
}

ConvertTo-Json -InputObject @($results) -Compress
