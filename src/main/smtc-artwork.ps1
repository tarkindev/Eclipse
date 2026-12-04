# Eclipse artwork helper.
#
# Long-running helper that reads album artwork for an SMTC session and returns
# it as a data URL. win-media-control-enhanced handles everything else (state
# and transport control). Its own thumbnail reader fails silently under
# Windows PowerShell 5.1, so artwork is read here instead.
#
# Protocol (one request per line on stdin, one reply per line on stdout):
#   request:  <id>\t<sourceAppUserModelId or empty for current session>
#   reply:    <id>\t<data URL or empty>
#
# Must run with -MTA so WinRT async callbacks can complete while we wait.

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
[Console]::InputEncoding = $utf8

$winmd = Join-Path $env:WINDIR 'System32\WinMetadata'
$gac = Join-Path $env:WINDIR 'Microsoft.NET\assembly\GAC_MSIL'
$references = @(
  'System.dll',
  (Join-Path $gac 'System.Runtime\v4.0_4.0.0.0__b03f5f7f11d50a3a\System.Runtime.dll'),
  (Join-Path $winmd 'Windows.Foundation.winmd'),
  (Join-Path $winmd 'Windows.Media.winmd'),
  (Join-Path $winmd 'Windows.Storage.winmd')
)

$source = @'
using System;
using System.Threading;
using Windows.Foundation;
using Windows.Media.Control;
using Windows.Storage.Streams;

public static class EclipseArtwork {
  static T Wait<T>(IAsyncOperation<T> op) {
    DateTime until = DateTime.UtcNow.AddSeconds(5);
    while (op.Status == AsyncStatus.Started) {
      if (DateTime.UtcNow > until) { op.Cancel(); throw new TimeoutException(); }
      Thread.Sleep(5);
    }
    return op.GetResults();
  }

  public static string Read(string appId) {
    var manager = Wait(GlobalSystemMediaTransportControlsSessionManager.RequestAsync());
    GlobalSystemMediaTransportControlsSession target = null;
    if (!string.IsNullOrEmpty(appId)) {
      foreach (var s in manager.GetSessions()) {
        if (s.SourceAppUserModelId == appId) { target = s; break; }
      }
    }
    if (target == null) target = manager.GetCurrentSession();
    if (target == null) return "";

    var props = Wait(target.TryGetMediaPropertiesAsync());
    if (props == null || props.Thumbnail == null) return "";

    using (var stream = Wait(props.Thumbnail.OpenReadAsync())) {
      uint size = (uint)stream.Size;
      if (size == 0 || size > 16 * 1024 * 1024) return "";
      using (var reader = new DataReader(stream)) {
        uint loaded = Wait(reader.LoadAsync(size));
        var bytes = new byte[loaded];
        reader.ReadBytes(bytes);
        string type = string.IsNullOrEmpty(stream.ContentType) ? "image/png" : stream.ContentType;
        return "data:" + type + ";base64," + Convert.ToBase64String(bytes);
      }
    }
  }
}
'@

$provider = New-Object Microsoft.CSharp.CSharpCodeProvider
$params = New-Object System.CodeDom.Compiler.CompilerParameters
$params.GenerateInMemory = $true
foreach ($ref in $references) { [void]$params.ReferencedAssemblies.Add($ref) }
$compiled = $provider.CompileAssemblyFromSource($params, $source)
if ($compiled.Errors.HasErrors) {
  foreach ($e in $compiled.Errors) { [Console]::Error.WriteLine($e.ToString()) }
  exit 1
}

[Console]::Out.WriteLine("ready`t")
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $parts = $line.Split("`t", 2)
  $id = $parts[0]
  $appId = if ($parts.Length -gt 1) { $parts[1] } else { '' }
  $result = ''
  try { $result = [EclipseArtwork]::Read($appId) } catch { $result = '' }
  [Console]::Out.WriteLine("$id`t$result")
  [Console]::Out.Flush()
}
