# Emulador de un Arduino con el protocolo de PC Lap Counter (v1.06).
#
# Hace de convertidor de cuentavueltas (Slotrain, Arduino de club...): manda
# [SFnn] por un puerto COM y muestra lo que le llega del programa ([SL..], [PW..],
# [RC..], [CF..]...). Sirve para probar PC Lap Counter o PitWall sin aparato.
#
# Necesita un par de puertos COM virtuales unidos (com0com, p. ej. COM11 <-> COM12):
# el emulador abre uno y el programa el otro. Para probar dos aparatos a la vez,
# dos pares y dos emuladores (el segundo con -PrimerCarril 5).
#
# Uso (Windows PowerShell 5.1 o PowerShell 7):
#   powershell -ExecutionPolicy Bypass -File pclc-emulador.ps1 -Port COM11
#   ... -Carriles 2 -VueltaMs 5000 -Tiempo ms -Auto
#
# Teclas:
#   1..8   cruce manual del carril (PrimerCarril + tecla - 1)
#   A      vueltas automaticas on/off
#   S R P  botones: arrancar [BT01], reanudar [BT02], pausa [BT03]
#   E      fin de carrera [BT07]
#   Q      salir

param(
  [string]$Port = 'COM11',
  [int]$Baud = 9600,
  [ValidateRange(1, 8)][int]$Carriles = 4,
  [ValidateRange(1, 99)][int]$PrimerCarril = 1,
  [int]$VueltaMs = 6000,
  # pc   = [SFnn]           (el programa mide la vuelta)
  # ms   = [SFnn$65287]     (vuelta medida por el aparato)
  # hora = [SFnn?13:20:15.123]
  [ValidateSet('pc', 'ms', 'hora')][string]$Tiempo = 'pc',
  [switch]$Auto
)

$ErrorActionPreference = 'Stop'

$sp = New-Object System.IO.Ports.SerialPort $Port, $Baud, 'None', 8, 'One'
$sp.DtrEnable = $true
$sp.RtsEnable = $true
$sp.Encoding = [System.Text.Encoding]::ASCII
try { $sp.Open() } catch {
  Write-Host "No se puede abrir $Port : $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}

$reloj = [System.Diagnostics.Stopwatch]::StartNew()
$rnd = New-Object System.Random
$ultimo = @{}      # carril -> ms del ultimo cruce
$proximo = @{}     # carril -> ms del proximo cruce automatico
$entrada = ''

function Ts { (Get-Date).ToString('HH:mm:ss.fff') }

function Enviar([string]$msg) {
  $sp.Write($msg)
  Write-Host "$(Ts)  >> $msg" -ForegroundColor Green
}

function Siguiente([int]$carril) {
  $f = 0.9 + 0.2 * $rnd.NextDouble()
  $proximo[$carril] = $reloj.ElapsedMilliseconds + [int]($VueltaMs * $f)
}

function Cruce([int]$carril) {
  $ahora = $reloj.ElapsedMilliseconds
  $nn = '{0:D2}' -f $carril
  switch ($Tiempo) {
    'pc'   { $msg = "[SF$nn]" }
    'ms'   {
      if ($ultimo.ContainsKey($carril)) { $msg = "[SF$nn`$$($ahora - $ultimo[$carril])]" }
      else { $msg = "[SF$nn]" }
    }
    'hora' { $msg = "[SF$nn?$(Ts)]" }
  }
  $ultimo[$carril] = $ahora
  Enviar $msg
}

function Describir([string]$m) {
  $cod = if ($m.Length -ge 2) { $m.Substring(0, 2).ToUpper() } else { $m }
  switch ($cod) {
    'SL' { return 'luz' }
    'PW' { return 'corriente' }
    'RC' { return 'reloj de carrera' }
    'CF' { return 'cruce contado por el programa' }
    'FS' { return 'luz salida nula' }
    'SG' { return 'luz stop & go' }
    'FP' { return 'luz primer puesto' }
    'PT' { return 'luz pit' }
    'FL' { return 'combustible' }
    'LF' { return 'luz poco combustible' }
    'MF' { return 'luz deposito lleno' }
    'OF' { return 'luz sin combustible' }
    default { return '' }
  }
}

function Leer {
  if ($sp.BytesToRead -le 0) { return }
  $script:entrada += $sp.ReadExisting()
  while ($true) {
    $ini = $script:entrada.IndexOf('[')
    if ($ini -lt 0) { $script:entrada = ''; return }
    $fin = $script:entrada.IndexOf(']', $ini + 1)
    if ($fin -lt 0) { $script:entrada = $script:entrada.Substring($ini); return }
    $m = $script:entrada.Substring($ini + 1, $fin - $ini - 1)
    $script:entrada = $script:entrada.Substring($fin + 1)
    $d = Describir $m
    Write-Host "$(Ts)  << [$m]  $d" -ForegroundColor Cyan
  }
}

$ultimoCarril = $PrimerCarril + $Carriles - 1
Write-Host "Emulador PCLC en $Port @ $Baud - carriles $PrimerCarril..$ultimoCarril - tiempo: $Tiempo"
Write-Host "Teclas: 1-$Carriles cruce | A auto | S arrancar R reanudar P pausa E fin | Q salir"
if ($Auto) { for ($c = $PrimerCarril; $c -le $ultimoCarril; $c++) { Siguiente $c } }

try {
  while ($true) {
    Leer

    if ($Auto) {
      $ahora = $reloj.ElapsedMilliseconds
      for ($c = $PrimerCarril; $c -le $ultimoCarril; $c++) {
        if ($ahora -ge $proximo[$c]) { Cruce $c; Siguiente $c }
      }
    }

    while ([Console]::KeyAvailable) {
      $k = [Console]::ReadKey($true)
      $ch = [char]::ToUpper($k.KeyChar)
      if ($ch -ge '1' -and $ch -le '8') {
        $i = [int][string]$ch
        if ($i -le $Carriles) { Cruce ($PrimerCarril + $i - 1) }
      }
      elseif ($ch -eq 'A') {
        $Auto = -not $Auto
        if ($Auto) { for ($c = $PrimerCarril; $c -le $ultimoCarril; $c++) { Siguiente $c } }
        Write-Host "Auto: $Auto" -ForegroundColor Yellow
      }
      elseif ($ch -eq 'S') { Enviar '[BT01]' }
      elseif ($ch -eq 'R') { Enviar '[BT02]' }
      elseif ($ch -eq 'P') { Enviar '[BT03]' }
      elseif ($ch -eq 'E') { Enviar '[BT07]' }
      elseif ($ch -eq 'Q') { return }
    }

    Start-Sleep -Milliseconds 10
  }
}
finally {
  if ($sp.IsOpen) { $sp.Close() }
  Write-Host 'Puerto cerrado.'
}
