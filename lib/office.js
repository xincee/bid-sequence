// 借助本机 Word / WPS（COM 自动化）把 .doc / .html 转 .docx、把 .docx 转 .pdf
// 仅 Windows 可用；没装 Word/WPS 时返回 { ok:false, error:'NO_OFFICE' }，调用方自动降级。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PS_SCRIPT = String.raw`
param([string]$jobFile)
$ErrorActionPreference = 'Stop'
$job = Get-Content -Raw -Encoding UTF8 $jobFile | ConvertFrom-Json
$app = $null; $appName = ''
foreach ($id in @('Word.Application','KWPS.Application','WPS.Application')) {
  try { $app = New-Object -ComObject $id; $appName = $id; break } catch {}
}
if (-not $app) {
  @{ ok = $false; error = 'NO_OFFICE' } | ConvertTo-Json -Compress | Out-File -Encoding UTF8 $job.out
  exit 0
}
try { $app.Visible = $false } catch {}
try { $app.DisplayAlerts = 0 } catch {}
$results = @()
foreach ($t in $job.tasks) {
  $d = $null
  try {
    if ($t.fmt -eq 'replace') {
      $d = $app.Documents.Open($t.src, $false, $false)
      $n = 0
      foreach ($p in $t.pairs) {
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
                  $q = $r.Duplicate; $q.SetRange($pos, $r.End)
                  $f = $q.Find
                  $f.ClearFormatting()
                  if (-not $f.Execute([string]$p.k, $false, $false, $false, $false, $false, $true, 0)) { break }
                  # dates right after 成立时间/发证日期 etc. are company facts, not the signing date: leave them
                  $skipIt = $false
                  if ($p.skip) { try { $pr = $q.Duplicate; $pr.SetRange([Math]::Max($r.Start, $q.Start - 10), $q.Start); if ([string]$pr.Text -match [string]$p.skip) { $skipIt = $true } } catch {} }
                  if ($skipIt) { $pos = $q.End; continue }
                  $q.Text = [string]$p.v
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
                  $q = $r.Duplicate; $q.SetRange($pos, $r.End)
                  $f = $q.Find
                  $f.ClearFormatting()
                  if (-not $f.Execute([string]$p.k, $false, $false, $false, $false, $false, $true, 0)) { break }
                  $q.SetRange($q.Start + [int]$p.l, $q.End - [int]$p.r)
                  $q.Text = [string]$p.m
                  $hits++; $pos = $q.End + [int]$p.r
                }
                if ($hits -gt 0) { $n++ }
                $narrowDone = $true
              } catch { $narrowDone = $false }
            }
            if ((-not $dateDone) -and (-not $narrowDone)) {
              $f = $r.Find
              $f.ClearFormatting(); $f.Replacement.ClearFormatting()
              $ok = $f.Execute([string]$p.k, $false, $false, $false, $false, $false, $true, 0, $false, [string]$p.v, 2)
              if ($ok) { $n++ }
            }
          } catch {}
        }
      }
      $d.Save()
      try { $d.Close([ref]0) } catch { try { $d.Close() } catch {} }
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
    $results += @{ src = $t.src; dst = $t.dst; ok = (Test-Path -LiteralPath $t.dst) }
  } catch {
    if ($d) { try { $d.Close([ref]0) } catch {} }
    $results += @{ src = $t.src; dst = $t.dst; ok = $false; error = $_.Exception.Message }
  }
}
try { $app.Quit() } catch {}
@{ ok = $true; app = $appName; results = $results } | ConvertTo-Json -Depth 5 -Compress | Out-File -Encoding UTF8 $job.out
`;

let officeAvailable = null; // 缓存检测结果

/** tasks: [{src, dst, fmt:'docx'|'pdf'}] 或 [{src, fmt:'replace', pairs:[{k,v}]}]（原文件内查找替换并保存） */
function convert(tasks, timeoutMs = 300000) {
  return new Promise(resolve => {
    if (process.platform !== 'win32') return resolve({ ok: false, error: 'NOT_WINDOWS' });
    if (officeAvailable === false) return resolve({ ok: false, error: 'NO_OFFICE' });
    if (!tasks.length) return resolve({ ok: true, results: [] });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-office-'));
    const ps1 = path.join(dir, 'convert.ps1');
    const job = path.join(dir, 'job.json');
    const out = path.join(dir, 'out.json');
    fs.writeFileSync(ps1, '﻿' + PS_SCRIPT, 'utf8');
    fs.writeFileSync(job, JSON.stringify({ out, tasks }), 'utf8');
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1, job], { windowsHide: true });
    let err = '';
    p.stderr.on('data', d => { err += d.toString(); });
    const timer = setTimeout(() => { try { p.kill(); } catch { /* ignore */ } }, timeoutMs);
    p.on('error', e => { clearTimeout(timer); resolve({ ok: false, error: 'POWERSHELL_FAILED: ' + e.message }); });
    p.on('close', () => {
      clearTimeout(timer);
      let r;
      try { r = JSON.parse(fs.readFileSync(out, 'utf8').replace(/^﻿/, '')); }
      catch { r = { ok: false, error: 'CONVERT_FAILED ' + err.slice(0, 300) }; }
      if (r.ok === false && r.error === 'NO_OFFICE') officeAvailable = false;
      if (r.ok) { officeAvailable = true; if (r.results && !Array.isArray(r.results)) r.results = [r.results]; }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      resolve(r);
    });
  });
}

module.exports = { convert };
