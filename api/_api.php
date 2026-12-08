<?php
require_once __DIR__ . '/../backend/includes/functions.php';
set_exception_handler(static function(Throwable $e): void {
    [$status, $payload] = apiFailureResponse($e);
    apiJson($status, $payload);
});

/**
 * Cabeçalho Authorization da requisição. O Apache com mod_php (ex.: XAMPP no Windows) e o FastCGI
 * costumam não colocá-lo em $_SERVER; nesse caso ele é lido direto dos cabeçalhos recebidos.
 */
function apiAuthorizationHeader(): string
{
    foreach (['HTTP_AUTHORIZATION', 'REDIRECT_HTTP_AUTHORIZATION'] as $key) {
        if (isset($_SERVER[$key]) && is_string($_SERVER[$key]) && $_SERVER[$key] !== '') return $_SERVER[$key];
    }
    $headers = function_exists('getallheaders') ? getallheaders() : (function_exists('apache_request_headers') ? apache_request_headers() : []);
    foreach (is_array($headers) ? $headers : [] as $name => $value) {
        if (is_string($name) && strcasecmp($name, 'Authorization') === 0 && is_string($value)) return $value;
    }
    return '';
}

/** Expected input conflicts remain client errors; unexpected failures are logged. */
function apiFailureResponse(Throwable $error): array
{
    // "code" lets the apps tell "banco indisponível" apart from other server errors.
    if ($error instanceof DatabaseConfigurationException || $error instanceof DatabaseConnectionException) {
        return [503, ['error' => friendlyError($error), 'code' => 'database_unavailable']];
    }
    if ($error instanceof PDOException && in_array((string)$error->getCode(), ['42S02', '42S22'], true)) {
        return [503, ['error' => friendlyError($error), 'code' => 'database_outdated']];
    }
    if ($error instanceof PDOException) {
        $driverCode = (int) ($error->errorInfo[1] ?? 0);
        if ($driverCode === 1062) return [409, ['error' => 'Este e-mail ou telefone já está cadastrado.']];
        if ($driverCode === 1451) return [409, ['error' => 'Este registro ainda está associado a outros dados.']];
        if (in_array($driverCode, [1048, 1406, 1452, 3819, 4025], true)) {
            return [422, ['error' => 'Os dados informados são inválidos ou fazem referência a um registro inexistente.']];
        }
    }
    if ($error instanceof DomainException) return [422, ['error' => $error->getMessage()]];
    if ($error instanceof InvalidArgumentException) return [400, ['error' => $error->getMessage()]];
    return [500, ['error' => friendlyError($error)]];
}

function apiOptions(): void
{
    http_response_code(204);
    header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type, Authorization, X-CSRF-Token');
    exit;
}

function apiJson(int $status, array $payload): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type, Authorization, X-CSRF-Token');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function apiReadJson(): array
{
    $rawBody = file_get_contents('php://input');
    if ($rawBody === false || trim($rawBody) === '') {
        return [];
    }

    try {
        $decoded = json_decode($rawBody, true, 512, JSON_THROW_ON_ERROR);
    } catch (JsonException $e) {
        apiJson(400, ['error' => 'JSON inválido.']);
    }
    if (!is_array($decoded) || !str_starts_with(ltrim($rawBody), '{')) {
        apiJson(400, ['error' => 'Envie um objeto JSON.']);
    }
    foreach ($decoded as $key => $value) {
        if (!is_scalar($value) && $value !== null && !($key === 'metadata' && is_array($value))) {
            apiJson(400, ['error' => 'Campos JSON inválidos.']);
        }
    }
    return $decoded;
}

function apiPublicUser(array $user): array
{
    unset($user['senha'],$user['two_factor_code_hash'],$user['two_factor_expires_at'],$user['documento_certificado'],$user['cpf']);
    return $user;
}

function apiTokenUser(?string $token): ?array
{
    if (!is_string($token) || trim($token) === '') {
        return null;
    }

    if (!preg_match('/^[a-f0-9]{64}$/',$token)) return null;
    $row=dbRow('SELECT user_id FROM sessions WHERE token=? AND created_at>DATE_SUB(NOW(),INTERVAL 7 DAY)',[hash('sha256',$token)]);
    $user = $row ? findUserById((int)$row['user_id']) : null;
    if ($user === null || ($user['status'] ?? 'ativo') !== 'ativo' || !demoLoginAllowed((string)$user['email'])) {
        return null;
    }

    return $user;
}

function apiIssueToken(int $userId): string {
    $token=bin2hex(random_bytes(32));
    dbExecute('INSERT INTO sessions (user_id,token) VALUES (?,?)',[$userId,hash('sha256',$token)]);
    return $token;
}
