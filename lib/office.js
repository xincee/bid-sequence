// 借助本机 Word / WPS（COM 自动化）把 .doc / .html 转 .docx、把 .docx 转 .pdf
// 仅 Windows 可用；没装 Word/WPS 时返回 { ok:false, error:'NO_OFFICE' }，调用方自动降级。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const MAX_FIND_LEN = 150;
const NO_OFFICE_TTL_MS = 60 * 1000;

const PS_SCRIPT = String.raw`
param([string]$jobFile)
$ErrorActionPreference = 'Stop'
$job = Get-Content -Raw -Encoding UTF8 $jobFile | ConvertFrom-Json
function Split-Chunks([string]$s, [int]$maxLen = 150) {
  if ($null -eq $s) { return @('') }
  if ($s.Length -le $maxLen) { return @($s) }
  $out = @()
  for ($i = 0; $i -lt $s.Length; $i += $maxLen) {
    $len = [Math]::Min($maxLen, $s.Length - $i)
    $out += $s.Substring($i, $len)
  }
  return $out
}
function Find-LongRange($range, [int]$pos, [string[]]$chunks) {
  if (-not $chunks -or $chunks.Count -eq 0) { return $null }
  if ($chunks.Count -eq 1) {
    $q = $range.Duplicate; $q.SetRange($pos, $range.End)
    $f = $q.Find; $f.ClearFormatting()
    if ($f.Execute([string]$chunks[0], $false, $false, $false, $false, $false, $true, 0)) { return $q }
    return $null
  }
  $scan = $pos; $guard = 0
  while ($guard -lt 500 -and $scan -lt $range.End) {
    $guard++
    $q0 = $range.Duplicate; $q0.SetRange($scan, $range.End)
    $f0 = $q0.Find; $f0.ClearFormatting()
    if (-not $f0.Execute([string]$chunks[0], $false, $false, $false, $false, $false, $true, 0)) { return $null }
    $curEnd = $q0.End; $allOk = $true
    for ($ci = 1; $ci -lt $chunks.Count; $ci++) {
      $ck = [string]$chunks[$ci]
      $qn = $range.Duplicate; $qn.SetRange($curEnd, [Math]::Min($range.End, $curEnd + $ck.Length + 4))
      $fn = $qn.Find; $fn.ClearFormatting()
      if (-not $fn.Execute($ck, $false, $false, $false, $false, $false, $true, 0) -or ($qn.Start -ne $curEnd)) {
        $allOk = $false; break
      }
      $curEnd = $qn.End
    }
    if ($allOk) {
      $full = $range.Duplicate; $full.SetRange($q0.Start, $curEnd)
      return $full
    }
    $scan = $q0.Start + 1
  }
  return $null
}
function Set-LongRangeText($q, [string[]]$chunks) {
  if (-not $chunks -or $chunks.Count -eq 0) { $q.Text = ''; return }
  $q.Text = [string]$chunks[0]
  for ($ci = 1; $ci -lt $chunks.Count; $ci++) {
    $q.InsertAfter([string]$chunks[$ci])
  }
}

$prePids = @()
try { $prePids = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match '^(WINWORD|wps|et|wpp)$' } | Select-Object -ExpandProperty Id) } catch {}

$app = $null; $appName = ''
foreach ($id in @('Word.Application','KWPS.Application','WPS.Application')) {
  try { $app = New-Object -ComObject $id; $appName = $id; break } catch {}
}
if (-not $app) {
  @{ ok = $false; error = 'NO_OFFICE' } | ConvertTo-Json -Compress | Out-File -Encoding UTF8 $job.out
  exit 0
}
if ($job.comPidFile) {
  try {
    $newPids = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { ($_.ProcessName -match '^(WINWORD|wps|et|wpp)$') -and ($prePids -notcontains $_.Id) } | Select-Object -ExpandProperty Id)
    $embedPids = @()
    foreach ($np in $newPids) {
      try {
        $wmi = Get-CimInstance Win32_Process -Filter "ProcessId = $np" -ErrorAction SilentlyContinue
        if ($wmi -and ($wmi.CommandLine -match 'Embedding|Automation')) { $embedPids += $np }
      } catch {}
    }
    if ($embedPids.Count -gt 0) { ($embedPids -join [Environment]::NewLine) | Out-File -Encoding ASCII $job.comPidFile }
  } catch {}
}
try { $app.Visible = $false } catch {}
try { $app.DisplayAlerts = 0 } catch {}
$results = @()
try {
  foreach ($t in $job.tasks) {
    $d = $null
    try {
      if ($t.fmt -eq 'replace') {
        $d = $app.Documents.Open($t.src, $false, $false)
        $n = 0
        foreach ($p in $t.pairs) {
          $kChunks = if ($p.kChunks) { @($p.kChunks | ForEach-Object { [string]$_ }) } else { @(Split-Chunks ([string]$p.k) 150) }
          $vChunks = if ($p.vChunks) { @($p.vChunks | ForEach-Object { [string]$_ }) } else { @(Split-Chunks ([string]$p.v) 150) }
          $mChunks = if ($p.mChunks) { @($p.mChunks | ForEach-Object { [string]$_ }) } elseif ($null -ne $p.m) { @(Split-Chunks ([string]$p.m) 150) } else { $null }
          $ranges = @()
          try { foreach ($sr in $d.StoryRanges) { $ranges += $sr } } catch {}
          if ($ranges.Count -eq 0) { $ranges = @($d.Content) }
          foreach ($r in $ranges) {
            try {
              $dateDone = $false
              if ([string]$p.v -match '\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日') {
                # date: replace one by one, then take the underline off 年/月/日 so only the digits keep it
                try {
                  $pos = $r.Start; $guard = 0; $hits = 0
                  while ($guard -lt 500) {
                    $guard++
                    $q = Find-LongRange $r $pos $kChunks
                    if (-not $q) { break }
                    # dates right after 成立时间/发证日期 etc. are company facts, not the signing date: leave them
                    $skipIt = $false
                    if ($p.skip) { try { $pr = $q.Duplicate; $pr.SetRange([Math]::Max($r.Start, $q.Start - 10), $q.Start); if ([string]$pr.Text -match [string]$p.skip) { $skipIt = $true } } catch {} }
                    if ($skipIt) { $pos = $q.End; continue }
                    Set-LongRangeText $q $vChunks
                    foreach ($ch in $q.Characters) { if ('年月日'.Contains([string]$ch.Text)) { try { $ch.Font.Underline = 0 } catch {} } }
                    $hits++; $pos = $q.End
                  }
                  if ($hits -gt 0) { $n++ }
                  $dateDone = $true
                } catch { $dateDone = $false }
              }
              $narrowDone = $false
              if ((-not $dateDone) -and ($null -ne $p.m) -and (([int]$p.l -gt 0) -or ([int]$p.r -gt 0))) {
                # find the whole old text, then replace only the changed middle part, so the unchanged words keep their own underline/font
                try {
                  $pos = $r.Start; $guard = 0; $hits = 0
                  while ($guard -lt 500) {
                    $guard++
                    $q = Find-LongRange $r $pos $kChunks
                    if (-not $q) { break }
                    $q.SetRange($q.Start + [int]$p.l, $q.End - [int]$p.r)
                    Set-LongRangeText $q $mChunks
                    $hits++; $pos = $q.End + [int]$p.r
                  }
                  if ($hits -gt 0) { $n++ }
                  $narrowDone = $true
                } catch { $narrowDone = $false }
              }
              if ((-not $dateDone) -and (-not $narrowDone)) {
                if ($kChunks.Count -eq 1 -and $vChunks.Count -eq 1) {
                  $f = $r.Find
                  $f.ClearFormatting(); $f.Replacement.ClearFormatting()
                  $ok = $f.Execute([string]$kChunks[0], $false, $false, $false, $false, $false, $true, 0, $false, [string]$vChunks[0], 2)
                  if ($ok) { $n++ }
                } else {
                  $pos = $r.Start; $guard = 0; $hits = 0
                  while ($guard -lt 500) {
                    $guard++
                    $q = Find-LongRange $r $pos $kChunks
                    if (-not $q) { break }
                    Set-LongRangeText $q $vChunks
                    $hits++; $pos = $q.End
                  }
                  if ($hits -gt 0) { $n++ }
                }
              }
            } catch {}
          }
        }
        $d.Save()
        try { $d.Close([ref]0) } catch { try { $d.Close() } catch {} }
        $d = $null
        $results += @{ src = $t.src; dst = $t.src; ok = $true; replaced = $n }
        continue
      }
      if ($t.fmt -eq 'cells') {
        $d = $app.Documents.Open($t.src, $false, $false)
        $n = 0
        foreach ($tbl in $d.Tables) {
          $rc = 0; try { $rc = $tbl.Rows.Count } catch {}
          for ($ri = 1; $ri -le $rc; $ri++) {
            try {
              $lab = ($tbl.Cell($ri, 2).Range.Text -replace '[\s\x07]', '')
              foreach ($p in $t.pairs) {
                if ($lab -eq [string]$p.k) { $tbl.Cell($ri, 3).Range.Text = [string]$p.v; $n++ }
              }
            } catch {}
          }
        }
        $d.Save()
        try { $d.Close([ref]0) } catch { try { $d.Close() } catch {} }
        $d = $null
        $results += @{ src = $t.src; dst = $t.src; ok = ($n -gt 0); replaced = $n }
        continue
      }
      if ($t.fmt -eq 'cellpatch') {
        # commitment letter: locate row by number+label, replace only the changed characters inside the content cell
        $d = $app.Documents.Open($t.src, $false, $false)
        $n = 0; $fb = @(); $miss = @()
        foreach ($c in @($t.cells)) {
          $hit = $null
          foreach ($tbl in $d.Tables) {
            $rc = 0; try { $rc = $tbl.Rows.Count } catch {}
            for ($ri = 1; $ri -le $rc; $ri++) {
              try {
                $no = ($tbl.Cell($ri, 1).Range.Text -replace '[\s\x07]', '')
                $lab = ($tbl.Cell($ri, 2).Range.Text -replace '[\s\x07]', '')
                if ((($no -eq [string]$c.no) -and $lab.StartsWith([string]$c.k2)) -or ($lab -eq [string]$c.k)) { $hit = $tbl.Cell($ri, 3); break }
              } catch {}
            }
            if ($hit) { break }
          }
          if (-not $hit) { $miss += $c.no; continue }
          $okAll = $false
          if ($c.ops) {
            $okAll = $true
            $ops = @($c.ops)
            for ($oi = $ops.Count - 1; $oi -ge 0; $oi--) {
              $op = $ops[$oi]
              try {
                $cr = $hit.Range
                $r = $d.Range($cr.Start, $cr.End)
                $f = $r.Find
                $f.ClearFormatting()
                try { $f.MatchByte = $true } catch {}
                $found = $f.Execute([string]$op.find, $true, $false, $false, $false, $false, $true, 0)
                $cnt = 0; if ($op.nth) { $cnt = [int]$op.nth }
                while ($found -and $cnt -gt 0) {
                  $r = $d.Range($r.End, $cr.End)
                  $f = $r.Find
                  $f.ClearFormatting()
                  try { $f.MatchByte = $true } catch {}
                  $found = $f.Execute([string]$op.find, $true, $false, $false, $false, $false, $true, 0)
                  $cnt--
                }
                if ($found -and $r.Start -ge $cr.Start -and $r.End -le $cr.End) {
                  $r.SetRange($r.Start + [int]$op.left, $r.End - [int]$op.right)
                  $r.Text = [string]$op.repl
                } else { $okAll = $false; break }
              } catch { $okAll = $false; break }
            }
          }
          if (-not $okAll) {
            $hit.Range.Text = [string]$c.full
            if ($c.clearU) { try { $hit.Range.Font.Underline = 0 } catch {} }
            $fb += $c.no
          }
          $n++
        }
        $d.Save()
        try { $d.Close([ref]0) } catch { try { $d.Close() } catch {} }
        $d = $null
        $results += @{ src = $t.src; dst = $t.src; ok = ($n -gt 0); replaced = $n; fallback = $fb; miss = $miss }
        continue
      }
      $d = $app.Documents.Open($t.src, $false, $true)
      if ($t.fmt -eq 'pdf') {
        try { $d.ExportAsFixedFormat($t.dst, 17) } catch { try { $d.SaveAs2($t.dst, 17) } catch { $d.SaveAs([ref]$t.dst, [ref]17) } }
      } else {
        try { $d.SaveAs2($t.dst, 12) } catch { try { $d.SaveAs([ref]$t.dst, [ref]12) } catch { $d.SaveAs($t.dst, 12) } }
      }
      try { $d.Close([ref]0) } catch { try { $d.Close() } catch {} }
      $d = $null
      $results += @{ src = $t.src; dst = $t.dst; ok = (Test-Path -LiteralPath $t.dst) }
    } catch {
      if ($d) { try { $d.Close([ref]0) } catch {} }
      $results += @{ src = $t.src; dst = $t.dst; ok = $false; error = $_.Exception.Message }
    }
  }
} finally {
  if ($d) { try { $d.Close([ref]0) } catch {} }
  if ($app) { try { $app.Quit() } catch {} }
}
@{ ok = $true; app = $appName; results = $results } | ConvertTo-Json -Depth 5 -Compress | Out-File -Encoding UTF8 $job.out
`;

let officeUnavailableUntil = 0; // 短暂缓存不可用状态（默认 60s），避免永久锁死

function resetOfficeCache() {
  officeUnavailableUntil = 0;
}

function isOfficeUnavailable(now = Date.now()) {
  return officeUnavailableUntil > now;
}

function chunkString(str, maxLen = MAX_FIND_LEN) {
  const s = String(str ?? '');
  if (!s || s.length <= maxLen) return [s];
  const out = [];
  for (let i = 0; i < s.length; i += maxLen) out.push(s.slice(i, i + maxLen));
  return out;
}

function chunkReplacePairs(pairs, maxLen = MAX_FIND_LEN) {
  return (pairs || []).map(p => {
    const k = String(p.k ?? '');
    const v = String(p.v ?? '');
    const out = {
      ...p,
      kChunks: chunkString(k, maxLen),
      vChunks: chunkString(v, maxLen),
    };
    if (p.m !== undefined && p.m !== null) out.mChunks = chunkString(String(p.m), maxLen);
    return out;
  });
}

function prepareTasks(tasks, maxLen = MAX_FIND_LEN) {
  return (tasks || []).map(t => {
    if (t && t.fmt === 'replace' && Array.isArray(t.pairs)) {
      return { ...t, pairs: chunkReplacePairs(t.pairs, maxLen) };
    }
    return t;
  });
}

function killProcessTree(pid, comPidFile, execFn = execFile) {
  if (process.platform === 'win32') {
    if (pid) {
      try { execFn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {}); } catch { /* ignore */ }
    }
    if (comPidFile && fs.existsSync(comPidFile)) {
      try {
        const pids = fs.readFileSync(comPidFile, 'utf8').split(/\s+/).map(s => s.trim()).filter(s => /^\d+$/.test(s));
        for (const cpid of pids) {
          try { execFn('taskkill', ['/PID', cpid, '/T', '/F'], { windowsHide: true }, () => {}); } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
    }
  }
}

/** tasks: [{src, dst, fmt:'docx'|'pdf'}] 或 [{src, fmt:'replace', pairs:[{k,v}]}]（原文件内查找替换并保存） */
function convert(tasks, timeoutMs = 300000, opts = {}) {
  return new Promise(resolve => {
    const spawnFn = opts._spawn || spawn;
    const execFn = opts._execFile || execFile;
    if (process.platform !== 'win32' && !opts._spawn) return resolve({ ok: false, error: 'NOT_WINDOWS' });
    if (opts.resetCache) resetOfficeCache();
    const now = typeof opts._now === 'function' ? opts._now() : Date.now();
    if (!opts.force && officeUnavailableUntil > now) return resolve({ ok: false, error: 'NO_OFFICE', cached: true });
    if (!tasks || !tasks.length) return resolve({ ok: true, results: [] });
    const preparedTasks = prepareTasks(tasks, opts.maxFindLen || MAX_FIND_LEN);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-office-'));
    const ps1 = path.join(dir, 'convert.ps1');
    const job = path.join(dir, 'job.json');
    const out = path.join(dir, 'out.json');
    const comPidFile = path.join(dir, 'com.pids');
    fs.writeFileSync(ps1, '\ufeff' + PS_SCRIPT, 'utf8');
    fs.writeFileSync(job, JSON.stringify({ out, comPidFile, tasks: preparedTasks }), 'utf8');
    const p = spawnFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1, job], { windowsHide: true });
    let err = '';
    let timedOut = false;
    let settled = false;
    let killGraceTimer = null;
    const finish = res => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killGraceTimer) clearTimeout(killGraceTimer);
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      resolve(res);
    };
    if (p.stderr && typeof p.stderr.on === 'function') p.stderr.on('data', d => { err += d.toString(); });
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(p.pid, comPidFile, execFn);
      try { p.kill(); } catch { /* ignore */ }
      killGraceTimer = setTimeout(() => {
        try { p.kill('SIGKILL'); } catch { /* ignore */ }
        finish({ ok: false, error: 'TIMEOUT' });
      }, opts._killGraceMs ?? 1500);
    }, timeoutMs);
    p.on('error', e => {
      finish({ ok: false, error: 'POWERSHELL_FAILED: ' + e.message });
    });
    p.on('close', () => {
      if (timedOut) return finish({ ok: false, error: 'TIMEOUT' });
      let r;
      try { r = JSON.parse(fs.readFileSync(out, 'utf8').replace(/^\ufeff/, '')); }
      catch { r = { ok: false, error: 'CONVERT_FAILED ' + err.slice(0, 300) }; }
      const tNow = typeof opts._now === 'function' ? opts._now() : Date.now();
      if (r.ok === false && r.error === 'NO_OFFICE') officeUnavailableUntil = tNow + (opts.ttlMs ?? NO_OFFICE_TTL_MS);
      if (r.ok) { officeUnavailableUntil = 0; if (r.results && !Array.isArray(r.results)) r.results = [r.results]; }
      finish(r);
    });
  });
}

module.exports = {
  convert,
  resetOfficeCache,
  isOfficeUnavailable,
  chunkString,
  chunkReplacePairs,
  prepareTasks,
  killProcessTree,
  MAX_FIND_LEN,
  NO_OFFICE_TTL_MS,
};
