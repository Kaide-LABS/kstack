# Question 1: installs one tiny tool with the real package managers for Windows and hands their folders to start-probe.mjs. Used by a temporary workflow.
$ErrorActionPreference = "Continue"
$t = Join-Path $env:RUNNER_TEMP "kstool"; New-Item -ItemType Directory -Force $t | Out-Null
Set-Content "$t\package.json" '{"name":"kstool","version":"1.0.0","bin":{"kstool":"k.js"}}'
Set-Content "$t\k.js" "#!/usr/bin/env node`nprocess.stdout.write(JSON.stringify(process.argv.slice(2)))"
$tgz = Join-Path $t (cd $t; npm pack --silent); cd $env:GITHUB_WORKSPACE
$dirs = @()
function Add($n, $d) { $d = "$d".Trim(); Write-Host "$n -> $d"; if ($d) { Get-ChildItem $d -Filter "kstool*" -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "   $($_.Name) $($_.LinkType)" } ; $script:dirs += "$n=$d" } }
npm i -g $tgz | Out-Null; $npmDir = (npm prefix -g); Add "npm" $npmDir
$link = Join-Path $env:RUNNER_TEMP "nvm4w nodejs"; New-Item -ItemType Junction -Path $link -Target $npmDir | Out-Null; Add "nvm for Windows (junction to the npm folder)" $link
npm i -g pnpm yarn bun | Out-Null
$env:PNPM_HOME = Join-Path $env:RUNNER_TEMP "pnpm-home"; New-Item -ItemType Directory -Force "$env:PNPM_HOME\bin" | Out-Null; $env:PATH = "$env:PNPM_HOME;$env:PNPM_HOME\bin;$env:PATH"
pnpm add -g $tgz; $pd = @("$env:PNPM_HOME\bin", $env:PNPM_HOME) | Where-Object { Test-Path "$_\kstool*" } | Select-Object -First 1; Add "pnpm" $pd
yarn global add "file:$tgz" | Out-Null; Add "yarn" (yarn global bin)
bun install -g $tgz; Add "bun" "$env:USERPROFILE\.bun\bin"
try {
  Invoke-Expression "& {$(Invoke-RestMethod https://get.scoop.sh)} -RunAsAdmin" | Out-Null
  $env:PATH = "$env:USERPROFILE\scoop\shims;$env:PATH"
  $zip = Join-Path $t "s.zip"; Set-Content "$t\kstool.cmd" "@node `"%~dp0k.js`" %*"; Compress-Archive -Force "$t\kstool.cmd","$t\k.js" $zip
  Set-Content "$t\kstool.json" (@{version="1.0";url="file:///$($zip.Replace('\','/'))";hash=(Get-FileHash $zip).Hash.ToLower();bin="kstool.cmd"} | ConvertTo-Json)
  scoop install "$t\kstool.json"; Add "scoop (cmd)" "$env:USERPROFILE\scoop\shims"
} catch { Write-Host "scoop: $_" }
try {
  choco install volta -y --no-progress | Select-Object -Last 2; $vb = "$env:ProgramFiles\Volta"; $env:VOLTA_HOME = "$env:LOCALAPPDATA\Volta"
  & "$vb\volta.exe" install node@22; $env:PATH = "$vb;$env:VOLTA_HOME\bin;$env:PATH"; & "$vb\npm.exe" i -g $tgz; Add "volta" "$env:VOLTA_HOME\bin"
} catch { Write-Host "volta: $_" }
"KSP_REAL=$($dirs -join '|')" | Out-File -Append -Encoding utf8 $env:GITHUB_ENV
# An app execution alias, as the Microsoft Store makes them. A real one is used when the machine has it; this one shows how the file looks to Node.
$src = @"
using System; using System.Runtime.InteropServices; using System.Text; using Microsoft.Win32.SafeHandles;
public static class A { [DllImport("kernel32",SetLastError=true,CharSet=CharSet.Unicode)] static extern SafeFileHandle CreateFileW(string n,uint a,uint s,IntPtr p,uint c,uint f,IntPtr t);
[DllImport("kernel32",SetLastError=true)] static extern bool DeviceIoControl(SafeFileHandle h,uint c,byte[] i,int n,IntPtr o,int on,out int r,IntPtr ov);
public static int Make(string p,string pkg,string app,string exe){ var d=Encoding.Unicode.GetBytes(pkg+"\0"+app+"\0"+exe+"\0"+"0\0"); var b=new byte[12+d.Length]; BitConverter.GetBytes(0x8000001Bu).CopyTo(b,0); BitConverter.GetBytes((ushort)(4+d.Length)).CopyTo(b,4); BitConverter.GetBytes(3).CopyTo(b,8); d.CopyTo(b,12);
using(var h=CreateFileW(p,0x40000000,0,IntPtr.Zero,1,0x02200000,IntPtr.Zero)){ int r; return DeviceIoControl(h,0x900A4,b,b.Length,IntPtr.Zero,0,out r,IntPtr.Zero)?0:Marshal.GetLastWin32Error(); } } }
"@
Add-Type $src
$ad = Join-Path $env:RUNNER_TEMP "aliases"; New-Item -ItemType Directory -Force $ad | Out-Null
Write-Host "alias made, error code: $([A]::Make("$ad\ksalias.exe","Fake.Tool_0123456789abc","Fake.Tool_0123456789abc!App",(Get-Command node).Source))"
Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WindowsApps" -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "WindowsApps: $($_.Name) $($_.Attributes)" }
winget --version
node -e "const fs=require('fs');for(const f of process.argv.slice(1))for(const k of ['statSync','lstatSync','existsSync','accessSync']){try{const r=fs[k](f);console.log(k,f,typeof r==='object'?'isFile='+r.isFile():r)}catch(e){console.log(k,f,'ERROR',e.code)}}" "$ad\ksalias.exe" "$env:LOCALAPPDATA\Microsoft\WindowsApps\winget.exe"
"KSP_ALIASES=$ad" | Out-File -Append -Encoding utf8 $env:GITHUB_ENV
exit 0
