# CondoConnect · servidor no próprio computador (Windows + XAMPP) com túnel do Cloudflare.
#
# Use pelo arquivo INICIAR-SERVIDOR.bat, na raiz do projeto (dois cliques).
# O que este script faz, em ordem:
#   1. confere o XAMPP e a pasta do projeto (precisa estar dentro de C:\xampp\htdocs);
#   2. liga o MySQL e o Apache do XAMPP, se ainda não estiverem ligados;
#   3. cria o banco db_sisc, grava o .env e importa as tabelas e os dados de exemplo (só na primeira vez);
#   4. libera as contas de teste (APP_DEMO_LOGIN=1);
#   5. baixa o cloudflared (só na primeira vez) e abre um túnel HTTPS gratuito para o celular acessar;
#   6. mostra o endereço para digitar no app e confere que ele responde pela internet.
# O app funciona enquanto esta janela estiver aberta. O endereço muda a cada vez que o túnel é aberto.

param(
    [string]$Xampp = 'C:\xampp',
    [int]$PortaApache = 80,
    [string]$Banco = 'db_sisc'
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
# Texto encaminhado aos programas (php.exe) em UTF-8 sem BOM: com BOM, o primeiro valor chega como "\uFEFF127.0.0.1".
$OutputEncoding = New-Object Text.UTF8Encoding $false

function Passo([string]$texto) { Write-Host ''; Write-Host "==> $texto" -ForegroundColor Cyan }
function Ok([string]$texto) { Write-Host "    OK: $texto" -ForegroundColor Green }
function Falha([string]$texto) {
    Write-Host ''
    Write-Host "ERRO: $texto" -ForegroundColor Red
    exit 1
}
function PortaAberta([int]$porta) {
    $cliente = New-Object Net.Sockets.TcpClient
    try {
        $tentativa = $cliente.BeginConnect('127.0.0.1', $porta, $null, $null)
        if (-not $tentativa.AsyncWaitHandle.WaitOne(500)) { return $false }
        $cliente.EndConnect($tentativa)
        return $true
    } catch { return $false } finally { $cliente.Close() }
}
function EsperarPorta([int]$porta, [int]$segundos) {
    for ($i = 0; $i -lt $segundos; $i++) {
        if (PortaAberta $porta) { return $true }
        Start-Sleep -Seconds 1
    }
    return $false
}
function LerTexto([string]$url) {
    # Devolve o corpo mesmo quando o servidor responde com erro (ex.: 503 do banco).
    try {
        return (Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 20).Content
    } catch {
        $resposta = $_.Exception.Response
        if ($resposta) {
            try { return (New-Object IO.StreamReader($resposta.GetResponseStream())).ReadToEnd() } catch {}
        }
        return ''
    }
}
function Nativo([scriptblock]$comando) {
    # No Windows PowerShell, um programa externo que escreve no stderr vira erro e, com
    # ErrorActionPreference=Stop, derruba o script. Aqui o resultado é conferido pelo $LASTEXITCODE.
    $anterior = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & $comando } finally { $ErrorActionPreference = $anterior }
}
function Mostrar {
    # Mostra a saída do php.exe/mysql.exe recuada; linhas do stderr chegam como ErrorRecord.
    process {
        $texto = "$_"
        if ($_ -is [Management.Automation.ErrorRecord]) {
            $texto = $_.Exception.Message
            if ($texto -eq 'System.Management.Automation.RemoteException') { $texto = '' }
        }
        Write-Host "    $texto"
    }
}
function DefinirNoEnv([string]$arquivo, [string]$chave, [string]$valor) {
    $linhas = @()
    if (Test-Path $arquivo) { $linhas = @([IO.File]::ReadAllLines($arquivo)) }
    $achou = $false
    for ($i = 0; $i -lt $linhas.Count; $i++) {
        if ($linhas[$i] -match "^\s*$chave\s*=") { $linhas[$i] = "$chave=$valor"; $achou = $true }
    }
    if (-not $achou) { $linhas += "$chave=$valor" }
    # UTF-8 sem BOM: o PHP lê o .env linha a linha.
    [IO.File]::WriteAllLines($arquivo, [string[]]$linhas, (New-Object Text.UTF8Encoding $false))
}

Write-Host 'CondoConnect · servidor no computador + túnel do Cloudflare' -ForegroundColor White

# 1. XAMPP e pasta do projeto -------------------------------------------------------------
Passo 'Conferindo o XAMPP e a pasta do projeto'
$php = Join-Path $Xampp 'php\php.exe'
$mysql = Join-Path $Xampp 'mysql\bin\mysql.exe'
$mysqld = Join-Path $Xampp 'mysql\bin\mysqld.exe'
$httpd = Join-Path $Xampp 'apache\bin\httpd.exe'
foreach ($programa in @($php, $mysql, $mysqld, $httpd)) {
    if (-not (Test-Path $programa)) {
        Falha "Não encontrei $programa. Instale o XAMPP (https://www.apachefriends.org) em $Xampp e rode de novo."
    }
}
Ok "XAMPP em $Xampp"

$projeto = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path.TrimEnd('\')
$htdocs = (Join-Path $Xampp 'htdocs').TrimEnd('\')
if ((Split-Path $projeto -Parent).TrimEnd('\') -ne $htdocs) {
    Falha ("O projeto precisa ficar direto dentro de $htdocs.`n" +
        "       Agora ele está em: $projeto`n" +
        "       Mova a pasta para $htdocs\sisc-test e dê dois cliques em INICIAR-SERVIDOR.bat de novo.")
}
$pasta = Split-Path $projeto -Leaf
if ($pasta -notmatch '^[A-Za-z0-9._-]+$') {
    Falha "Renomeie a pasta '$pasta' para um nome sem espaços nem acentos, por exemplo: sisc-test"
}
$local = "http://localhost:$PortaApache/$pasta"
Ok "Projeto em $projeto (no navegador: $local)"

# 2. MySQL e Apache ------------------------------------------------------------------------
Passo 'Ligando o MySQL e o Apache'
if (-not (PortaAberta 3306)) {
    Start-Process -FilePath $mysqld -ArgumentList "--defaults-file=`"$(Join-Path $Xampp 'mysql\bin\my.ini')`"" -WindowStyle Hidden
    if (-not (EsperarPorta 3306 30)) {
        Falha 'O MySQL não ligou. Abra o painel do XAMPP (xampp-control.exe), clique em Start no MySQL e veja a mensagem em vermelho.'
    }
}
Ok 'MySQL na porta 3306'
if (-not (PortaAberta $PortaApache)) {
    Start-Process -FilePath $httpd -WorkingDirectory (Join-Path $Xampp 'apache') -WindowStyle Hidden
    if (-not (EsperarPorta $PortaApache 30)) {
        Falha ("O Apache não ligou na porta $PortaApache. Abra o painel do XAMPP e clique em Start no Apache.`n" +
            "       Se a porta estiver ocupada (Skype, IIS, outro servidor), feche o programa que a usa.")
    }
}
$ping = LerTexto "$local/api/mobile.php?action=ping"
if ($ping -notmatch '"mobile_api"\s*:\s*1') {
    Falha ("A porta $PortaApache respondeu, mas não com o CondoConnect em $local.`n" +
        "       Confira se é o Apache do XAMPP que está nessa porta e se a pasta está em $htdocs.")
}
Ok "Apache respondendo em $local"

# 3. Banco de dados ----------------------------------------------------------------------
Passo "Preparando o banco $Banco"
$env_ = Join-Path $projeto '.env'
Push-Location $projeto
try {
    Nativo { & $php tools\configurar-banco.php --testar *> $null }
    $bancoPronto = ($LASTEXITCODE -eq 0)
    if (-not $bancoPronto) {
        # O XAMPP vem com o usuário root sem senha. Se você definiu uma senha, ela é pedida aqui.
        $senha = ''
        Nativo { & $mysql -u root -h 127.0.0.1 -e 'SELECT 1' *> $null }
        if ($LASTEXITCODE -ne 0) {
            $segura = Read-Host 'Senha do usuário root do MySQL do XAMPP' -AsSecureString
            $senha = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($segura))
        }
        $argumentos = @('-u', 'root', '-h', '127.0.0.1')
        if ($senha -ne '') { $argumentos += "--password=$senha" }
        Nativo { & $mysql @argumentos -e "CREATE DATABASE IF NOT EXISTS ``$Banco`` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;" 2>&1 | Mostrar }
        if ($LASTEXITCODE -ne 0) { Falha 'Não consegui criar o banco. Confira a senha do root do MySQL no XAMPP.' }
        # Respostas do configurar-banco.php: endereço, porta, banco, usuário, senha, importar? migrar?
        Nativo { @('127.0.0.1', '3306', $Banco, 'root', $senha, 's', 's') | & $php tools\configurar-banco.php 2>&1 | Mostrar }
        if ($LASTEXITCODE -ne 0) { Falha 'A configuração do banco falhou; a mensagem acima diz o motivo.' }
    }
} finally { Pop-Location }
Ok 'Banco com as tabelas e os dados de exemplo'

# 4. Contas de teste e subpasta -------------------------------------------------------------
DefinirNoEnv $env_ 'APP_DEMO_LOGIN' '1'
DefinirNoEnv $env_ 'APP_BASE_PATH' "/$pasta"
$saude = LerTexto "$local/api/mobile.php?action=health"
if ($saude -notmatch '"ok"\s*:\s*true') {
    Falha "O teste do banco pelo site não passou. Resposta: $saude`n       Abra $local/api/mobile.php?action=health no navegador para ver de novo."
}
Ok 'Contas de teste liberadas e banco respondendo pelo Apache'

# 5. Túnel do Cloudflare -------------------------------------------------------------------
Passo 'Abrindo o túnel do Cloudflare'
$pastaCf = Join-Path $env:LOCALAPPDATA 'CondoConnect'
$cloudflared = Join-Path $pastaCf 'cloudflared.exe'
if (-not (Test-Path $cloudflared)) {
    New-Item -ItemType Directory -Force -Path $pastaCf | Out-Null
    $arquitetura = 'amd64'
    if (-not [Environment]::Is64BitOperatingSystem) { $arquitetura = '386' }
    Write-Host '    Baixando o cloudflared (só na primeira vez)...'
    try {
        Invoke-WebRequest -UseBasicParsing -OutFile $cloudflared `
            -Uri "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-$arquitetura.exe"
    } catch {
        Remove-Item $cloudflared -ErrorAction SilentlyContinue
        Falha "Não consegui baixar o cloudflared: $($_.Exception.Message)`n       Confira a internet do computador e rode de novo."
    }
}
$registro = Join-Path $pastaCf 'tunel.log'
Remove-Item $registro -ErrorAction SilentlyContinue
$tunel = Start-Process -FilePath $cloudflared -ArgumentList @('tunnel', '--no-autoupdate', '--url', "http://localhost:$PortaApache") `
    -RedirectStandardError $registro -NoNewWindow -PassThru

$endereco = ''
for ($i = 0; $i -lt 60 -and -not $endereco; $i++) {
    Start-Sleep -Seconds 1
    if ($tunel.HasExited) { break }
    if (Test-Path $registro) {
        $leitor = New-Object IO.StreamReader([IO.File]::Open($registro, 'Open', 'Read', 'ReadWrite'))
        $texto = $leitor.ReadToEnd(); $leitor.Close()
        $achado = [regex]::Match($texto, 'https://[a-z0-9-]+\.trycloudflare\.com')
        if ($achado.Success) { $endereco = $achado.Value }
    }
}
if (-not $endereco) {
    if (-not $tunel.HasExited) { Stop-Process -Id $tunel.Id -Force -ErrorAction SilentlyContinue }
    Falha "O túnel não abriu. Veja o registro em $registro.`n       Redes de escola ou empresa às vezes bloqueiam o Cloudflare; tente outra rede (ex.: roteador do celular)."
}
$enderecoApp = "$endereco/$pasta"

# 6. Conferência pela internet ----------------------------------------------------------------
Write-Host '    Túnel aberto. Conferindo pela internet (pode levar alguns segundos)...'
$pelaInternet = $false
for ($i = 0; $i -lt 30 -and -not $pelaInternet; $i++) {
    if ((LerTexto "$enderecoApp/api/mobile.php?action=health") -match '"ok"\s*:\s*true') { $pelaInternet = $true } else { Start-Sleep -Seconds 2 }
}
try { Set-Clipboard -Value $enderecoApp } catch {}

Write-Host ''
Write-Host '================================================================' -ForegroundColor Green
Write-Host ' Endereço para digitar no app (já copiado):' -ForegroundColor Green
Write-Host ''
Write-Host "   $enderecoApp" -ForegroundColor Yellow
Write-Host ''
if ($pelaInternet) {
    Write-Host ' Conferido: o servidor e o banco respondem pela internet.' -ForegroundColor Green
} else {
    Write-Host ' Aviso: ainda não respondeu pela internet. Espere um minuto e toque em "Testar conexão" no app.' -ForegroundColor Yellow
}
Write-Host '================================================================' -ForegroundColor Green
Write-Host ''
Write-Host ' No celular: abra o CondoConnect > "Alterar o endereço do condomínio" > cole o endereço acima'
Write-Host ' > "Testar conexão" > entre com uma conta de teste. Senha de todas: DemoCondo@2026!'
Write-Host ''
Write-Host '   Administrador  perfil44@demo.example.test'
Write-Host '   Síndico        perfil41@demo.example.test'
Write-Host '   Morador        perfil1@demo.example.test'
Write-Host '   Prestador      perfil25@demo.example.test'
Write-Host ''
Write-Host " Site no navegador: $enderecoApp/pages/login.php"
Write-Host ''
Write-Host ' Deixe esta janela aberta. Fechar a janela desliga o túnel e o app para de conectar.' -ForegroundColor Cyan
Write-Host ' Da próxima vez o endereço será outro: digite o novo no app.' -ForegroundColor Cyan

try { Wait-Process -Id $tunel.Id } finally {
    if (-not $tunel.HasExited) { Stop-Process -Id $tunel.Id -Force -ErrorAction SilentlyContinue }
}
Write-Host ''
Write-Host "O túnel foi encerrado. Registro: $registro" -ForegroundColor Yellow
