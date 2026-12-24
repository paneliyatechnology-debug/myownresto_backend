import { spawn } from 'node:child_process';
import { join } from 'node:path';

// Scripts are fixed. Names and ticket bytes travel through stdin, never through the shell.
function powershell(script: string, input = '') {
  return new Promise<string>((resolve, reject) => {
    const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const source = "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);\n" + script;
    const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(source, 'utf16le').toString('base64')], { windowsHide: true, timeout: 15000 });
    let result = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { result += chunk; });
    child.stderr.resume();
    child.once('error', reject);
    child.stdin.once('error', reject);
    child.stdin.end(input);
    child.once('close', code => code === 0 ? resolve(result.trim()) : reject(new Error('Windows spooler unavailable')));
  });
}

export async function windowsDevices() {
  const output = await powershell(String.raw`
$ports = @(Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -like 'USBPRINT\*' } | ForEach-Object {
  $path = 'HKLM:\SYSTEM\CurrentControlSet\Enum\' + $_.InstanceId + '\Device Parameters'
  (Get-ItemProperty -LiteralPath $path -Name PortName -ErrorAction SilentlyContinue).PortName
})
Get-CimInstance Win32_Printer | Where-Object { $_.PortName -match '^USB\d+$' -and !$_.Network } | ForEach-Object {
  $p = $_
  $config = Get-PrintConfiguration -PrinterName $p.Name -ErrorAction SilentlyContinue
  [PSCustomObject]@{ queue=$p.Name; model=$p.DriverName; port=$p.PortName; paper=[string]$config.PaperSize;
    ready=([bool]($ports -contains $p.PortName) -and !$p.WorkOffline -and $p.PrinterStatus -notin @(6,7) -and !($p.PrinterState -band 1)) }
} | ConvertTo-Json -Compress
`);
  type WinDevice = { queue: string; model: string; port: string; paper: string; ready: boolean };
  if (!output) return [];
  const rows: WinDevice | WinDevice[] = JSON.parse(output);
  return Array.isArray(rows) ? rows : [rows];
}

const rawSpool = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TicketSpool {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public class Doc { public string name="POS ticket"; public string file=null; public string type="RAW"; }
  [DllImport("winspool.drv", CharSet=CharSet.Unicode)] static extern bool OpenPrinter(string name,out IntPtr handle,IntPtr defaults);
  [DllImport("winspool.drv", CharSet=CharSet.Unicode)] static extern int StartDocPrinter(IntPtr h, int level, [In] Doc doc);
  [DllImport("winspool.drv")] static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv")] static extern bool WritePrinter(IntPtr h, byte[] data, int size, out int written);
  [DllImport("winspool.drv")] static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv")] static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv")] static extern bool AbortPrinter(IntPtr h);
  [DllImport("winspool.drv")] static extern bool ClosePrinter(IntPtr h);
  public static void Send(string queue,byte[] data) {
    IntPtr h; int n;
    if (!OpenPrinter(queue,out h,IntPtr.Zero)) throw new Exception();
    try {
      if (StartDocPrinter(h,1,new Doc())==0) throw new Exception();
      if (!StartPagePrinter(h) || !WritePrinter(h,data,data.Length,out n) || n!=data.Length ||
          !EndPagePrinter(h) || !EndDocPrinter(h)) { AbortPrinter(h); throw new Exception(); }
    } finally { ClosePrinter(h); }
  }
}
'@
[TicketSpool]::Send($queue,$data)
`;

export async function sendWindows(queue: string, payload: Buffer, raw: boolean) {
  const script = String.raw`
$queue = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
$data = [Convert]::FromBase64String([Console]::ReadLine())
$p = Get-CimInstance Win32_Printer | Where-Object { $_.Name -eq $queue }
if (!$p -or $p.WorkOffline -or $p.PrinterStatus -in @(6,7) -or ($p.PrinterState -band 1)) { throw 'Unavailable' }
`;
  await powershell(script + (raw ? rawSpool : '[Text.Encoding]::UTF8.GetString($data) | Out-Printer -Name $queue'),
    Buffer.from(queue).toString('base64') + '\n' + payload.toString('base64') + '\n');
}
