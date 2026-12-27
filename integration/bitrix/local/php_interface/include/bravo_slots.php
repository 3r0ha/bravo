<?php
/**
 * Bravo Slots: интеграция 1С-Битрикс (модуль sale) с внешним сервисом слотов доставки.
 *
 * Что делает файл:
 *  - InflateCheckout — ОСНОВНОЙ сценарий brav-o.ru: конструктор надува webtu:inflate_constructor
 *                 (ajax.php): слоты сервиса → calendar, бронь сразу после создания заказа, отмена заказа при 409;
 *  - Config     — настройки (env → /bitrix|local/.settings_extra.php → b_option → значения по умолчанию);
 *  - ApiClient  — клиент REST API сервиса (HttpClient, таймауты, 1 повтор при сетевой ошибке/5xx);
 *  - OrderSlot  — чтение/запись свойств заказа DELIVERY_SLOT_* по символьному коду;
 *  - Handlers   — обработчики событий sale:
 *        OnSaleOrderBeforeSaved   — бронь слота ДО записи заказа (ошибка 409 → заказ не сохраняется,
 *                                   покупатель видит «Выбранное время уже занято, выберите другое»);
 *        OnSaleOrderSaved         — заказ записан: отменяем старые брони, снимаем компенсацию;
 *        OnSaleOrderCanceled      — отмена заказа → POST /reservations/{id}/cancel;
 *        OnSaleStatusOrderChange  — переход в «отменяющий» статус → то же;
 *        OnSaleComponentOrderJsData        — на странице sale.order.ajax подключаем JS и конфиг;
 *        OnSaleComponentOrderShowAjaxAnswer — сообщаем JS, что слот заняли (обновить виджет);
 *    и shutdown-компенсация: если бронь создана, а заказ так и не записался, бронь отменяется.
 *
 * Подключение: из /local/php_interface/init.php (см. init.snippet.php):
 *     require_once __DIR__ . '/include/bravo_slots.php';
 *     \Bravo\Slots\Integration::register();
 *
 * Требования: PHP 8.0+, модуль sale на D7 (события OnSaleOrder*, sale ≥ 16; getDeliveryIdList — sale ≥ 18.0.0).
 * Кодировка файла — UTF-8 (сайт тоже должен быть в UTF-8; в актуальных версиях ядра другой режим не поддерживается).
 */

namespace Bravo\Slots;

use Bitrix\Main\Application;
use Bitrix\Main\Config\Configuration;
use Bitrix\Main\Config\Option;
use Bitrix\Main\Event;
use Bitrix\Main\EventManager;
use Bitrix\Main\EventResult;
use Bitrix\Main\Page\Asset;
use Bitrix\Main\Web\HttpClient;
use Bitrix\Sale\Order;
use Bitrix\Sale\ResultError;

// Файл не должен выполняться при прямом HTTP-обращении: без ядра Битрикса классов Main нет.
if (!class_exists(\Bitrix\Main\Loader::class)) {
    return;
}

/* ------------------------------------------------------------------------------------------------
 * Тексты для покупателя / менеджера
 * ---------------------------------------------------------------------------------------------- */

final class Messages
{
    public const SLOT_TAKEN = 'Выбранное время уже занято, выберите другое';
    public const SLOT_REQUIRED = 'Выберите время доставки';
    public const SLOT_INVALID = 'Некорректное время доставки, выберите интервал заново';
    public const SERVICE_UNAVAILABLE = 'Не удалось забронировать время доставки. Попробуйте ещё раз через минуту';
    public const MANAGER_NOT_RESERVED = '[Слоты доставки] Время %s %s НЕ забронировано в сервисе слотов (%s). Проверьте вручную.';
}

/* ------------------------------------------------------------------------------------------------
 * Настройки
 * ---------------------------------------------------------------------------------------------- */

final class Config
{
    /** ID «модуля» для b_option (модуль может быть не установлен — Option работает с любым ID). */
    public const OPTION_MODULE_ID = 'bravo.slots';
    /** Секция в /bitrix/.settings_extra.php (или /local/.settings_extra.php в main ≥ 24.100). */
    public const SETTINGS_SECTION = 'bravo_slots';

    /** Базовый URL API для запросов с сервера Битрикса (может быть внутренним адресом). */
    public string $apiBaseUrl = '';
    /** Базовый URL API для браузера (виджет, GET /api/v1/slots). Пусто → = apiBaseUrl. */
    public string $publicBaseUrl = '';
    /** URL скрипта виджета. Пусто → {publicBaseUrl}/widget/bravo-slots.js. */
    public string $widgetUrl = '';
    /** Bearer-ключ. Хранить в env или .settings_extra.php, не в b_option и не в git. */
    public string $apiKey = '';

    public int $connectTimeout = 2;   // сек, установка соединения (HttpClient::setTimeout / socketTimeout)
    public int $streamTimeout = 5;    // сек, чтение ответа (HttpClient::setStreamTimeout / streamTimeout)
    public int $retries = 1;          // повторов при сетевой ошибке/502/503/504 (с тем же externalOrderId)

    /** ID служб доставки, для которых нужен слот. Пусто → слот допускается для любой доставки. */
    public array $deliveryIds = [];
    /** Требовать выбор слота при оформлении через sale.order.ajax (если виджет был показан). */
    public bool $requireSlot = true;
    /** Сервис недоступен при оформлении: 'allow' — сохранить заказ без брони и пометить; 'block' — показать ошибку. */
    public string $onServiceError = 'allow';
    /** Статусы заказа, переход в которые освобождает слот (кроме флага «Отменён»), напр. ['OT']. */
    public array $cancelStatusIds = [];
    /** При сохранении существующего заказа со слотом, но без брони (сбой при оформлении) — попробовать забронировать. */
    public bool $retryMissingOnUpdate = true;
    /** Часовой пояс сервиса — чтобы не пытаться бронировать прошедшие даты. */
    public string $timezone = 'Asia/Yekaterinburg';
    /** Префикс externalOrderId. */
    public string $externalIdPrefix = 'brav-o';
    /** CSS-селекторы (через запятую, по приоритету), ПОСЛЕ какого блока формы вставить виджет. */
    public string $mountAfter = '#bx-soa-delivery';
    /** Вывести init.js и конфиг на странице sale.order.ajax автоматически (через OnSaleComponentOrderJsData). */
    public bool $autoInjectAssets = true;
    /**
     * Бронировать НОВЫЕ заказы в OnSaleOrderBeforeSaved (рецепт для sale.order.ajax).
     * Для конструктора надува бронь делает InflateCheckout::reserveForOrder() после создания заказа —
     * там двойной брони не будет, т. к. конструктор не пишет DELIVERY_SLOT_* до первого save();
     * для надёжности можно выключить (before_saved_new_orders = N).
     */
    public bool $beforeSavedNewOrders = true;
    /** Кеш GET /api/v1/slots для расчёта calendar (сек). */
    public int $slotsCacheTtl = 20;
    /** URL init.js на сайте. */
    public string $initJsUrl = '/local/js/bravo_slots/init.js';

    /** Символьные коды свойств заказа. */
    public array $codes = [
        'DATE' => 'DELIVERY_SLOT_DATE',
        'HOUR' => 'DELIVERY_SLOT_HOUR',
        'LABEL' => 'DELIVERY_SLOT_LABEL',
        'RESERVATION_ID' => 'DELIVERY_SLOT_RESERVATION_ID',
        'EXTERNAL_ID' => 'DELIVERY_SLOT_EXTERNAL_ID', // необязательное свойство (ключ идемпотентности)
    ];

    private static ?Config $instance = null;

    public static function get(): self
    {
        if (self::$instance === null) {
            self::$instance = self::load();
        }
        return self::$instance;
    }

    /** Для тестов / смены настроек «на лету». */
    public static function reset(): void
    {
        self::$instance = null;
    }

    public function isEnabled(): bool
    {
        return $this->apiBaseUrl !== '' && $this->apiKey !== '';
    }

    public function getPublicBaseUrl(): string
    {
        return $this->publicBaseUrl !== '' ? $this->publicBaseUrl : $this->apiBaseUrl;
    }

    public function getWidgetUrl(): string
    {
        return $this->widgetUrl !== '' ? $this->widgetUrl : $this->getPublicBaseUrl() . '/widget/bravo-slots.js';
    }

    private static function load(): self
    {
        $cfg = new self();

        // 1) b_option (несекретное; правится через «Командную PHP-строку» или свою страницу настроек)
        $raw = [];
        foreach (self::keys() as $key) {
            $value = Option::get(self::OPTION_MODULE_ID, $key, '');
            if ($value !== '') {
                $raw[$key] = $value;
            }
        }

        // 2) .settings_extra.php — секреты и окружение: ['bravo_slots' => ['value' => [...], 'readonly' => true]]
        $section = Configuration::getValue(self::SETTINGS_SECTION);
        if (is_array($section)) {
            foreach ($section as $key => $value) {
                $raw[$key] = $value;
            }
        }

        // 3) переменные окружения (высший приоритет)
        $env = [
            'api_base_url' => 'BRAVO_SLOTS_API_BASE_URL',
            'public_base_url' => 'BRAVO_SLOTS_PUBLIC_BASE_URL',
            'api_key' => 'BRAVO_SLOTS_API_KEY',
        ];
        foreach ($env as $key => $name) {
            $value = getenv($name);
            if (is_string($value) && $value !== '') {
                $raw[$key] = $value;
            }
        }

        $cfg->apiBaseUrl = rtrim((string)($raw['api_base_url'] ?? ''), '/');
        $cfg->publicBaseUrl = rtrim((string)($raw['public_base_url'] ?? ''), '/');
        $cfg->widgetUrl = (string)($raw['widget_url'] ?? '');
        $cfg->apiKey = (string)($raw['api_key'] ?? '');
        $cfg->connectTimeout = max(1, (int)($raw['connect_timeout'] ?? $cfg->connectTimeout));
        $cfg->streamTimeout = max(1, (int)($raw['stream_timeout'] ?? $cfg->streamTimeout));
        $cfg->retries = max(0, min(3, (int)($raw['retries'] ?? $cfg->retries)));
        $cfg->deliveryIds = array_map('intval', self::toList($raw['delivery_ids'] ?? []));
        $cfg->requireSlot = self::toBool($raw['require_slot'] ?? $cfg->requireSlot);
        $cfg->onServiceError = (($raw['on_service_error'] ?? 'allow') === 'block') ? 'block' : 'allow';
        $cfg->cancelStatusIds = array_map('strval', self::toList($raw['cancel_status_ids'] ?? []));
        $cfg->retryMissingOnUpdate = self::toBool($raw['retry_missing_on_update'] ?? $cfg->retryMissingOnUpdate);
        $cfg->timezone = (string)($raw['timezone'] ?? $cfg->timezone);
        $cfg->externalIdPrefix = (string)($raw['external_id_prefix'] ?? $cfg->externalIdPrefix);
        $cfg->mountAfter = (string)($raw['mount_after'] ?? $cfg->mountAfter);
        $cfg->autoInjectAssets = self::toBool($raw['auto_inject_assets'] ?? $cfg->autoInjectAssets);
        $cfg->initJsUrl = (string)($raw['init_js_url'] ?? $cfg->initJsUrl);
        $cfg->beforeSavedNewOrders = self::toBool($raw['before_saved_new_orders'] ?? $cfg->beforeSavedNewOrders);
        $cfg->slotsCacheTtl = max(0, (int)($raw['slots_cache_ttl'] ?? $cfg->slotsCacheTtl));

        foreach (array_keys($cfg->codes) as $slotKey) {
            $optionKey = 'code_' . strtolower($slotKey);
            if (!empty($raw[$optionKey])) {
                $cfg->codes[$slotKey] = (string)$raw[$optionKey];
            }
        }

        return $cfg;
    }

    /** Ключи, которые читаются из b_option. api_key туда класть не рекомендуется. */
    private static function keys(): array
    {
        return [
            'api_base_url', 'public_base_url', 'widget_url', 'api_key',
            'connect_timeout', 'stream_timeout', 'retries',
            'delivery_ids', 'require_slot', 'on_service_error', 'cancel_status_ids',
            'retry_missing_on_update', 'timezone', 'external_id_prefix', 'mount_after',
            'auto_inject_assets', 'init_js_url', 'before_saved_new_orders', 'slots_cache_ttl',
            'code_date', 'code_hour', 'code_label', 'code_reservation_id', 'code_external_id',
        ];
    }

    private static function toList($value): array
    {
        if (is_array($value)) {
            return array_values(array_filter(array_map('trim', array_map('strval', $value)), 'strlen'));
        }
        return array_values(array_filter(array_map('trim', explode(',', (string)$value)), 'strlen'));
    }

    private static function toBool($value): bool
    {
        if (is_bool($value)) {
            return $value;
        }
        return in_array(strtolower(trim((string)$value)), ['1', 'y', 'yes', 'true', 'on'], true);
    }
}

/* ------------------------------------------------------------------------------------------------
 * Журнал: Настройки → Инструменты → Журнал событий (b_event_log), тип BRAVO_SLOTS_*
 * ---------------------------------------------------------------------------------------------- */

final class Logger
{
    public static function info(string $type, $itemId, array $data = []): void
    {
        self::write('INFO', $type, $itemId, $data);
    }

    public static function warning(string $type, $itemId, array $data = []): void
    {
        self::write('WARNING', $type, $itemId, $data);
    }

    public static function error(string $type, $itemId, array $data = []): void
    {
        self::write('ERROR', $type, $itemId, $data);
    }

    private static function write(string $severity, string $type, $itemId, array $data): void
    {
        $description = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PARTIAL_OUTPUT_ON_ERROR);
        try {
            if (class_exists('\CEventLog')) {
                \CEventLog::Add([
                    'SEVERITY' => $severity,
                    'AUDIT_TYPE_ID' => 'BRAVO_SLOTS_' . strtoupper($type),
                    'MODULE_ID' => 'sale',
                    'ITEM_ID' => (string)($itemId ?: 'new'),
                    'DESCRIPTION' => (string)$description,
                ]);
                return;
            }
        } catch (\Throwable $e) {
            // падаем в error_log ниже
        }
        error_log(sprintf('[bravo_slots] %s %s item=%s %s', $severity, $type, (string)$itemId, (string)$description));
    }
}

/* ------------------------------------------------------------------------------------------------
 * REST-клиент сервиса слотов
 * ---------------------------------------------------------------------------------------------- */

final class ApiResponse
{
    /** HTTP-статус; 0 — сетевая ошибка (нет ответа). */
    public int $status;
    /** Разобранный JSON-ответ или null. */
    public ?array $data;
    /** Текст сетевой ошибки / ошибки разбора. */
    public ?string $error;

    public function __construct(int $status, ?array $data, ?string $error = null)
    {
        $this->status = $status;
        $this->data = $data;
        $this->error = $error;
    }

    public function isSuccess(): bool
    {
        return ($this->status === 200 || $this->status === 201) && is_array($this->data);
    }

    public function isConflict(): bool
    {
        return $this->status === 409;
    }

    public function isValidationError(): bool
    {
        return $this->status === 422;
    }

    /** Имеет смысл повторить (запрос мог не дойти или сервис временно недоступен). */
    public function isRetryable(): bool
    {
        return $this->status === 0 || $this->status === 502 || $this->status === 503 || $this->status === 504;
    }

    public function errorCode(): string
    {
        if (is_array($this->data) && isset($this->data['error'])) {
            return (string)$this->data['error'];
        }
        return $this->status === 0 ? 'network_error' : 'http_' . $this->status;
    }

    public function describe(): string
    {
        $message = is_array($this->data) && isset($this->data['message']) ? (string)$this->data['message'] : (string)$this->error;
        return trim(sprintf('HTTP %d %s %s', $this->status, $this->errorCode(), $message));
    }
}

final class ApiClient
{
    private Config $config;

    public function __construct(Config $config)
    {
        $this->config = $config;
    }

    /**
     * POST /api/v1/reservations
     * 201 — создана; 200 — уже есть активная бронь с этим externalOrderId (идемпотентность);
     * 409 slot_unavailable; 422 validation_error.
     */
    public function createReservation(string $date, int $hour, string $externalOrderId, ?string $comment = null): ApiResponse
    {
        $body = [
            'date' => $date,
            'hour' => $hour,
            'externalOrderId' => $externalOrderId,
        ];
        if ($comment !== null && $comment !== '') {
            $body['comment'] = mb_substr($comment, 0, 500);
        }
        return $this->postJson('/api/v1/reservations', $body, true);
    }

    /** POST /api/v1/reservations/{id}/cancel → 200 {"id":"...","status":"cancelled"} */
    public function cancelReservation(string $reservationId): ApiResponse
    {
        return $this->postJson('/api/v1/reservations/' . rawurlencode($reservationId) . '/cancel', null, true);
    }

    /** GET /api/v1/slots (публичный) → {"timezone","generatedAt","days":[{"date","slots":[{"hour","label","available"}]}]} */
    public function getSlots(): ApiResponse
    {
        $http = new HttpClient([
            'socketTimeout' => $this->config->connectTimeout,
            'streamTimeout' => $this->config->streamTimeout,
        ]);
        $http->setHeader('Accept', 'application/json');
        try {
            $raw = $http->get($this->config->apiBaseUrl . '/api/v1/slots');
        } catch (\Throwable $e) {
            return new ApiResponse(0, null, $e->getMessage());
        }
        if ($raw === false) {
            return new ApiResponse(0, null, implode('; ', (array)$http->getError()));
        }
        $decoded = json_decode((string)$raw, true);
        return new ApiResponse((int)$http->getStatus(), is_array($decoded) ? $decoded : null, is_array($decoded) ? null : 'invalid JSON');
    }

    private function postJson(string $path, ?array $body, bool $retry): ApiResponse
    {
        $attempts = 1 + ($retry ? $this->config->retries : 0);
        $response = new ApiResponse(0, null, 'not_sent');
        for ($i = 0; $i < $attempts; $i++) {
            $response = $this->postOnce($path, $body);
            if (!$response->isRetryable()) {
                break;
            }
            if ($i + 1 < $attempts) {
                usleep(200000); // 200 мс перед повтором
            }
        }
        return $response;
    }

    private function postOnce(string $path, ?array $body): ApiResponse
    {
        // Опции конструктора socketTimeout/streamTimeout работают и в legacy-режиме, и в PSR-18 режиме (main ≥ 23.0).
        $http = new HttpClient([
            'socketTimeout' => $this->config->connectTimeout,
            'streamTimeout' => $this->config->streamTimeout,
            'waitResponse' => true,
        ]);
        $http->setTimeout($this->config->connectTimeout);
        $http->setStreamTimeout($this->config->streamTimeout);
        $http->setHeader('Authorization', 'Bearer ' . $this->config->apiKey);
        $http->setHeader('Content-Type', 'application/json');
        $http->setHeader('Accept', 'application/json');

        $payload = $body === null ? '{}' : (string)json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

        try {
            $raw = $http->post($this->config->apiBaseUrl . $path, $payload);
        } catch (\Throwable $e) {
            return new ApiResponse(0, null, get_class($e) . ': ' . $e->getMessage());
        }

        if ($raw === false) {
            // getError(): массив "код" => "сообщение"
            $errors = $http->getError();
            $text = is_array($errors) && $errors ? implode('; ', array_map(
                static fn($code, $msg) => $code . ': ' . $msg,
                array_keys($errors),
                array_values($errors)
            )) : 'unknown network error';
            return new ApiResponse(0, null, $text);
        }

        $status = (int)$http->getStatus();
        $data = null;
        $error = null;
        if ($raw !== '') {
            $decoded = json_decode((string)$raw, true);
            if (is_array($decoded)) {
                $data = $decoded;
            } else {
                $error = 'invalid JSON: ' . mb_substr((string)$raw, 0, 200);
            }
        }

        return new ApiResponse($status, $data, $error);
    }
}

/* ------------------------------------------------------------------------------------------------
 * Свойства заказа DELIVERY_SLOT_*
 * ---------------------------------------------------------------------------------------------- */

final class OrderSlot
{
    /** @var object[] PropertyValue по ключам DATE/HOUR/LABEL/RESERVATION_ID/EXTERNAL_ID */
    private array $items;

    private function __construct(array $items)
    {
        $this->items = $items;
    }

    /**
     * null — у заказа нет обязательных свойств (другой тип плательщика, свойство не привязано к выбранной
     * службе доставки и т. п.) — интеграция для такого заказа не работает.
     */
    public static function fromOrder(Order $order, Config $config): ?self
    {
        $collection = $order->getPropertyCollection();
        if (!$collection) {
            return null;
        }
        $items = [];
        foreach ($config->codes as $key => $code) {
            $item = self::findByCode($collection, $code);
            if ($item !== null) {
                $items[$key] = $item;
            }
        }
        if (!isset($items['DATE'], $items['HOUR'])) {
            return null;
        }
        if (!isset($items['RESERVATION_ID'])) {
            // Дата/час есть, а свойства для ID брони нет — бронировать нельзя (некуда сохранить ID для отмены).
            static $warned = false;
            if (!$warned) {
                $warned = true;
                Logger::warning('misconfigured', (int)$order->getId(), [
                    'message' => 'Нет свойства ' . $config->codes['RESERVATION_ID'] . ' у типа плательщика ' . $order->getPersonTypeId(),
                ]);
            }
            return null;
        }
        return new self($items);
    }

    private static function findByCode($collection, string $code)
    {
        // getItemByOrderPropertyCode() описан в «Работа со свойствами заказа» (api_d7/bitrix/sale/technique/property.php);
        // для старых версий — перебор с getField('CODE').
        if (method_exists($collection, 'getItemByOrderPropertyCode')) {
            return $collection->getItemByOrderPropertyCode($code);
        }
        foreach ($collection as $item) {
            if ((string)$item->getField('CODE') === $code) {
                return $item;
            }
        }
        return null;
    }

    public function date(): string
    {
        return $this->getString('DATE');
    }

    /** '' — час не выбран; иначе строка с числом 0..23. */
    public function hourRaw(): string
    {
        return $this->getString('HOUR');
    }

    public function hour(): int
    {
        return (int)$this->hourRaw();
    }

    public function label(): string
    {
        return $this->getString('LABEL');
    }

    public function reservationId(): string
    {
        return $this->getString('RESERVATION_ID');
    }

    public function hasSlot(): bool
    {
        return $this->date() !== '' && $this->hourRaw() !== '';
    }

    public function isValidFormat(): bool
    {
        $date = $this->date();
        $dt = \DateTimeImmutable::createFromFormat('!Y-m-d', $date);
        if (!$dt || $dt->format('Y-m-d') !== $date) {
            return false;
        }
        $hour = $this->hourRaw();
        return ctype_digit($hour) && (int)$hour >= 0 && (int)$hour <= 23;
    }

    /** Дата/час изменились в текущем сохранении (админка, API). Entity::isChanged() — публичный метод. */
    public function isSlotChanged(): bool
    {
        return $this->items['DATE']->isChanged() || $this->items['HOUR']->isChanged();
    }

    public function isPast(string $timezone): bool
    {
        try {
            $today = (new \DateTimeImmutable('now', new \DateTimeZone($timezone)))->format('Y-m-d');
        } catch (\Throwable $e) {
            $today = date('Y-m-d');
        }
        return $this->date() < $today;
    }

    public function setReservationId(string $id): void
    {
        $this->set('RESERVATION_ID', $id);
    }

    public function setLabel(string $label): void
    {
        $this->set('LABEL', $label);
    }

    public function setExternalId(string $externalId): void
    {
        $this->set('EXTERNAL_ID', $externalId);
    }

    public function setSlot(string $date, int $hour, string $label): void
    {
        $this->set('DATE', $date);
        $this->set('HOUR', (string)$hour);
        $this->set('LABEL', $label);
    }

    public function clearSlot(): void
    {
        $this->set('DATE', '');
        $this->set('HOUR', '');
        $this->set('LABEL', '');
        $this->set('RESERVATION_ID', '');
    }

    private function getString(string $key): string
    {
        if (!isset($this->items[$key])) {
            return '';
        }
        $value = $this->items[$key]->getValue();
        if (is_array($value) || $value === null) {
            return '';
        }
        return trim((string)$value);
    }

    private function set(string $key, string $value): void
    {
        if (isset($this->items[$key]) && $this->getString($key) !== $value) {
            $this->items[$key]->setValue($value);
        }
    }
}

/* ------------------------------------------------------------------------------------------------
 * Обработчики событий
 * ---------------------------------------------------------------------------------------------- */

final class Handlers
{
    /**
     * Брони, созданные в этом запросе, которые надо ОТМЕНИТЬ, если заказ так и не будет записан
     * (компенсация). Ключ — объект заказа (SplObjectStorage держит ссылку → нет переиспользования id объектов).
     */
    private static ?\SplObjectStorage $cancelOnFailure = null;
    /** Старые брони, которые надо отменить, когда заказ успешно записан (смена слота). */
    private static ?\SplObjectStorage $cancelOnSuccess = null;
    /** Уже отменённые в этом запросе брони (дедупликация OnSaleOrderCanceled + OnSaleStatusOrderChange). */
    private static array $cancelled = [];
    private static bool $shutdownRegistered = false;
    /** Код ошибки последней попытки брони — отдаём в JS через OnSaleComponentOrderShowAjaxAnswer. */
    private static ?string $lastFrontendError = null;
    private static bool $assetsInjected = false;

    /* ---------- OnSaleOrderBeforeSaved ---------- */

    /** >0 — сохранения, которые делает сама интеграция (InflateCheckout); логика брони в BeforeSaved пропускается. */
    private static int $suspended = 0;

    /** Выполнить $fn (обычно $order->save()) без логики брони в OnSaleOrderBeforeSaved. */
    public static function suspend(callable $fn)
    {
        self::$suspended++;
        try {
            return $fn();
        } finally {
            self::$suspended--;
        }
    }

    public static function onOrderBeforeSaved(Event $event): ?EventResult
    {
        try {
            $order = $event->getParameter('ENTITY');
            $config = Config::get();
            if (!$order instanceof Order || !$config->isEnabled() || self::$suspended > 0) {
                return null;
            }
            $slot = OrderSlot::fromOrder($order, $config);
            if ($slot === null) {
                return null;
            }
            if ((int)$order->getId() === 0) {
                return $config->beforeSavedNewOrders ? self::handleNewOrder($order, $slot, $config) : null;
            }
            $originalValues = $event->getParameter('VALUES');
            return self::handleExistingOrder($order, $slot, $config, is_array($originalValues) ? $originalValues : []);
        } catch (\Throwable $e) {
            // Ошибка в интеграции не должна ломать оформление заказа.
            Logger::error('exception', 'before_saved', ['message' => $e->getMessage(), 'file' => $e->getFile() . ':' . $e->getLine()]);
            return null;
        }
    }

    private static function handleNewOrder(Order $order, OrderSlot $slot, Config $config): ?EventResult
    {
        self::init();
        $pending = self::$cancelOnFailure->contains($order) ? self::$cancelOnFailure[$order] : null;

        // ID брони никогда не принимаем от клиента: в форме sale.order.ajax любое свойство можно подменить
        // через ORDER_PROP_<id>. Оставляем значение, только если это наша бронь из этого же запроса.
        if ($slot->reservationId() !== '' && ($pending === null || $pending['id'] !== $slot->reservationId())) {
            $slot->setReservationId('');
        }

        if (!self::isSlotDelivery($order, $config)) {
            $slot->clearSlot();
            return null;
        }

        if (!$slot->hasSlot()) {
            if ($config->requireSlot && self::checkoutUiWasShown()) {
                self::$lastFrontendError = 'slot_required';
                return self::error(Messages::SLOT_REQUIRED, 'BRAVO_SLOTS_REQUIRED');
            }
            return null;
        }

        if (!$slot->isValidFormat()) {
            self::$lastFrontendError = 'validation_error';
            return self::error(Messages::SLOT_INVALID, 'BRAVO_SLOTS_INVALID');
        }

        // Повторный save() того же объекта в этом же запросе с тем же слотом — бронь уже есть.
        if ($pending !== null) {
            if ($pending['date'] === $slot->date() && $pending['hour'] === $slot->hour()) {
                $slot->setReservationId($pending['id']);
                return null;
            }
            // Слот поменяли между двумя save() — старую бронь отменим сразу (заказ ещё не записан).
            self::cancelReservation($pending['id'], 'slot_changed_before_first_save', 0);
            self::$cancelOnFailure->detach($order);
        }

        $externalId = self::makeExternalId(0, $config);
        $slot->setExternalId($externalId);

        $response = (new ApiClient($config))->createReservation($slot->date(), $slot->hour(), $externalId);

        if ($response->isSuccess() && !empty($response->data['id'])) {
            $reservationId = (string)$response->data['id'];
            $slot->setReservationId($reservationId);
            if (!empty($response->data['label'])) {
                $slot->setLabel((string)$response->data['label']);
            }
            self::$cancelOnFailure[$order] = [
                'id' => $reservationId,
                'date' => $slot->date(),
                'hour' => $slot->hour(),
            ];
            self::registerShutdown();
            Logger::info('reserved', 'new', ['reservation' => $reservationId, 'externalOrderId' => $externalId, 'date' => $slot->date(), 'hour' => $slot->hour()]);
            return null;
        }

        if ($response->isConflict()) {
            self::$lastFrontendError = 'slot_unavailable';
            Logger::info('slot_unavailable', 'new', ['date' => $slot->date(), 'hour' => $slot->hour(), 'response' => $response->describe()]);
            return self::error(Messages::SLOT_TAKEN, 'BRAVO_SLOTS_SLOT_UNAVAILABLE');
        }

        if ($response->isValidationError()) {
            self::$lastFrontendError = 'validation_error';
            Logger::warning('validation_error', 'new', ['date' => $slot->date(), 'hour' => $slot->hour(), 'response' => $response->describe()]);
            return self::error(Messages::SLOT_INVALID, 'BRAVO_SLOTS_INVALID');
        }

        // Сеть / 5xx / 401 / неожиданный ответ.
        Logger::error('service_error', 'new', ['date' => $slot->date(), 'hour' => $slot->hour(), 'externalOrderId' => $externalId, 'response' => $response->describe()]);
        if ($config->onServiceError === 'block') {
            self::$lastFrontendError = 'service_unavailable';
            return self::error(Messages::SERVICE_UNAVAILABLE, 'BRAVO_SLOTS_SERVICE_UNAVAILABLE');
        }
        // fail-open: заказ сохраняем без брони, менеджеру — пометка в комментарии (покупатель её не видит).
        $slot->setReservationId('');
        self::appendManagerComment($order, sprintf(Messages::MANAGER_NOT_RESERVED, $slot->date(), $slot->label() ?: $slot->hourRaw() . ':00', $response->describe()));
        return null;
    }

    private static function handleExistingOrder(Order $order, OrderSlot $slot, Config $config, array $originalValues): ?EventResult
    {
        self::init();
        if ($order->isCanceled()) {
            return null; // освобождение слота — в OnSaleOrderCanceled (после успешной записи)
        }

        $orderId = (int)$order->getId();
        $slotChanged = $slot->isSlotChanged();
        $uncanceled = array_key_exists('CANCELED', $originalValues) && $originalValues['CANCELED'] === 'Y';
        $oldReservationId = $slot->reservationId();

        if (!$slot->hasSlot()) {
            if ($slotChanged && $oldReservationId !== '') {
                // Менеджер очистил слот → после записи заказа отменим бронь.
                self::scheduleCancelOnSuccess($order, $oldReservationId);
                $slot->setReservationId('');
                $slot->setLabel('');
            }
            return null;
        }

        $missing = $oldReservationId === '' && $config->retryMissingOnUpdate;
        if (!$slotChanged && !$uncanceled && !$missing) {
            return null;
        }
        if (!self::isSlotDelivery($order, $config)) {
            return null;
        }
        if (!$slot->isValidFormat()) {
            return $slotChanged ? self::error(Messages::SLOT_INVALID, 'BRAVO_SLOTS_INVALID') : null;
        }
        if (!$slotChanged && $slot->isPast($config->timezone)) {
            return null; // не пытаемся бронировать прошедшие даты при «фоновых» сохранениях (1С, оплата и т. п.)
        }

        // Блокируем сохранение только если слот поменял человек в этом сохранении.
        $blocking = $slotChanged;

        $externalId = self::makeExternalId($orderId, $config);
        $response = (new ApiClient($config))->createReservation(
            $slot->date(),
            $slot->hour(),
            $externalId,
            'Заказ №' . (string)$order->getField('ACCOUNT_NUMBER')
        );

        if ($response->isSuccess() && !empty($response->data['id'])) {
            $newId = (string)$response->data['id'];
            $slot->setReservationId($newId);
            $slot->setExternalId($externalId);
            if (!empty($response->data['label'])) {
                $slot->setLabel((string)$response->data['label']);
            }
            if ($oldReservationId !== '' && $oldReservationId !== $newId && !$uncanceled) {
                self::scheduleCancelOnSuccess($order, $oldReservationId);
            }
            self::$cancelOnFailure[$order] = ['id' => $newId, 'date' => $slot->date(), 'hour' => $slot->hour()];
            self::registerShutdown();
            Logger::info('reserved', $orderId, ['reservation' => $newId, 'old' => $oldReservationId, 'reason' => $slotChanged ? 'slot_changed' : ($uncanceled ? 'uncanceled' : 'missing')]);
            return null;
        }

        $context = ['date' => $slot->date(), 'hour' => $slot->hour(), 'response' => $response->describe()];
        if ($response->isConflict() || $response->isValidationError()) {
            Logger::warning($response->isConflict() ? 'slot_unavailable' : 'validation_error', $orderId, $context);
            if ($blocking) {
                return $response->isConflict()
                    ? self::error(Messages::SLOT_TAKEN, 'BRAVO_SLOTS_SLOT_UNAVAILABLE')
                    : self::error(Messages::SLOT_INVALID, 'BRAVO_SLOTS_INVALID');
            }
            return null;
        }

        Logger::error('service_error', $orderId, $context);
        if ($blocking && $config->onServiceError === 'block') {
            return self::error(Messages::SERVICE_UNAVAILABLE, 'BRAVO_SLOTS_SERVICE_UNAVAILABLE');
        }
        return null;
    }

    /* ---------- OnSaleOrderSaved ---------- */

    public static function onOrderSaved(Event $event): void
    {
        try {
            $order = $event->getParameter('ENTITY');
            if (!$order instanceof Order) {
                return;
            }
            self::init();
            // Заказ записан → компенсация не нужна.
            if (self::$cancelOnFailure->contains($order)) {
                self::$cancelOnFailure->detach($order);
            }
            // Смена слота: старые брони отменяем только теперь, когда новая гарантированно привязана к заказу.
            if (self::$cancelOnSuccess->contains($order)) {
                $ids = self::$cancelOnSuccess[$order];
                self::$cancelOnSuccess->detach($order);
                foreach ($ids as $id) {
                    self::cancelReservation($id, 'slot_changed', (int)$order->getId());
                }
            }
        } catch (\Throwable $e) {
            Logger::error('exception', 'saved', ['message' => $e->getMessage()]);
        }
    }

    /* ---------- OnSaleOrderCanceled (отложенное событие: после записи заказа, при любом изменении флага) ---------- */

    public static function onOrderCanceled(Event $event): void
    {
        try {
            $order = $event->getParameter('ENTITY');
            $config = Config::get();
            if (!$order instanceof Order || !$config->isEnabled() || !$order->isCanceled()) {
                return; // снятие отмены обрабатывается в OnSaleOrderBeforeSaved (повторная бронь)
            }
            self::releaseOrderSlot($order, $config, 'order_canceled');
        } catch (\Throwable $e) {
            Logger::error('exception', 'canceled', ['message' => $e->getMessage()]);
        }
    }

    /* ---------- OnSaleStatusOrderChange (отложенное событие; параметры ENTITY, VALUE, OLD_VALUE) ---------- */

    public static function onOrderStatusChange(Event $event): void
    {
        try {
            $config = Config::get();
            if (!$config->isEnabled() || !$config->cancelStatusIds) {
                return;
            }
            $order = $event->getParameter('ENTITY');
            $status = (string)$event->getParameter('VALUE');
            $oldStatus = (string)$event->getParameter('OLD_VALUE');
            if (!$order instanceof Order
                || !in_array($status, $config->cancelStatusIds, true)
                || in_array($oldStatus, $config->cancelStatusIds, true)) {
                return;
            }
            self::releaseOrderSlot($order, $config, 'status_' . $status);
        } catch (\Throwable $e) {
            Logger::error('exception', 'status_change', ['message' => $e->getMessage()]);
        }
    }

    private static function releaseOrderSlot(Order $order, Config $config, string $reason): void
    {
        $slot = OrderSlot::fromOrder($order, $config);
        if ($slot === null || $slot->reservationId() === '') {
            return;
        }
        // RESERVATION_ID не очищаем: событие приходит изнутри Order::save(), повторный save() здесь — рекурсия.
        // Повторная отмена той же брони безопасна: дедупликация в запросе + сервис отвечает статусом cancelled.
        self::cancelReservation($slot->reservationId(), $reason, (int)$order->getId());
    }

    /* ---------- sale.order.ajax: подключение JS и конфигурации ---------- */

    /** OnSaleComponentOrderJsData(&$arResult, &$arParams) — событие «старого» вида, регистрируется через addEventHandlerCompatible. */
    public static function onComponentJsData(&$arResult, &$arParams): void
    {
        try {
            $config = Config::get();
            if (!$config->isEnabled() || !$config->autoInjectAssets || self::$assetsInjected) {
                return;
            }
            self::$assetsInjected = true;
            self::injectAssets($config);
        } catch (\Throwable $e) {
            Logger::error('exception', 'js_data', ['message' => $e->getMessage()]);
        }
    }

    /** OnSaleComponentOrderShowAjaxAnswer(&$result) — добавляем в JSON-ответ признак ошибки слота. */
    public static function onComponentAjaxAnswer(&$result): void
    {
        if (self::$lastFrontendError !== null && is_array($result)) {
            $result['bravoSlots'] = ['error' => self::$lastFrontendError];
        }
    }

    /** Можно вызвать вручную из template.php шаблона, если автоподключение выключено. */
    public static function injectAssets(?Config $config = null): void
    {
        $config = $config ?? Config::get();
        $jsConfig = [
            'apiBase' => $config->getPublicBaseUrl(),
            'widgetSrc' => $config->getWidgetUrl(),
            'properties' => self::propertyMap($config),
            'deliveryIds' => $config->deliveryIds,
            'required' => $config->requireSlot,
            'mountAfter' => $config->mountAfter,
            'title' => 'Время доставки',
            'messages' => [
                'required' => Messages::SLOT_REQUIRED,
                'taken' => Messages::SLOT_TAKEN,
            ],
        ];
        $json = json_encode($jsConfig, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $asset = Asset::getInstance();
        $asset->addString('<script>window.BRAVO_SLOTS_CONFIG = ' . $json . ';</script>', true);
        $asset->addJs($config->initJsUrl);
    }

    /**
     * [PERSON_TYPE_ID => ['DATE' => id, 'HOUR' => id, 'LABEL' => id]] — ID свойств разные у каждого типа плательщика.
     * RESERVATION_ID / EXTERNAL_ID в браузер не отдаём: их заполняет только сервер.
     */
    private static function propertyMap(Config $config): array
    {
        $wanted = [
            $config->codes['DATE'] => 'DATE',
            $config->codes['HOUR'] => 'HOUR',
            $config->codes['LABEL'] => 'LABEL',
        ];
        $params = [
            'select' => ['ID', 'CODE', 'PERSON_TYPE_ID'],
            'filter' => ['@CODE' => array_keys($wanted), '=ACTIVE' => 'Y'],
        ];
        // \Bitrix\Sale\Property::getList — как в «Свойства заказа» (api_d7/bitrix/sale/technique/order_property.php);
        // OrderPropsTable — запасной вариант для старых версий.
        $rows = class_exists('\Bitrix\Sale\Property')
            ? \Bitrix\Sale\Property::getList($params)
            : \Bitrix\Sale\Internals\OrderPropsTable::getList($params);

        $map = [];
        while ($row = $rows->fetch()) {
            $map[(string)$row['PERSON_TYPE_ID']][$wanted[$row['CODE']]] = (int)$row['ID'];
        }
        return $map;
    }

    /* ---------- shutdown-компенсация ---------- */

    public static function onShutdown(): void
    {
        if (self::$cancelOnFailure === null || self::$cancelOnFailure->count() === 0) {
            return;
        }
        foreach (self::$cancelOnFailure as $order) {
            $info = self::$cancelOnFailure[$order];
            try {
                self::cancelReservation($info['id'], 'order_not_saved', (int)$order->getId());
            } catch (\Throwable $e) {
                error_log('[bravo_slots] compensation failed: ' . $e->getMessage());
            }
        }
        self::$cancelOnFailure = new \SplObjectStorage();
    }

    /* ---------- helpers ---------- */

    private static function init(): void
    {
        if (self::$cancelOnFailure === null) {
            self::$cancelOnFailure = new \SplObjectStorage();
        }
        if (self::$cancelOnSuccess === null) {
            self::$cancelOnSuccess = new \SplObjectStorage();
        }
    }

    private static function registerShutdown(): void
    {
        if (!self::$shutdownRegistered) {
            self::$shutdownRegistered = true;
            register_shutdown_function([self::class, 'onShutdown']);
        }
    }

    private static function scheduleCancelOnSuccess(Order $order, string $reservationId): void
    {
        $ids = self::$cancelOnSuccess->contains($order) ? self::$cancelOnSuccess[$order] : [];
        $ids[] = $reservationId;
        self::$cancelOnSuccess[$order] = array_values(array_unique($ids));
    }

    private static function cancelReservation(string $reservationId, string $reason, int $orderId): void
    {
        if ($reservationId === '' || isset(self::$cancelled[$reservationId])) {
            return;
        }
        self::$cancelled[$reservationId] = true;
        $config = Config::get();
        $response = (new ApiClient($config))->cancelReservation($reservationId);
        if ($response->isSuccess()) {
            Logger::info('cancelled', $orderId, ['reservation' => $reservationId, 'reason' => $reason]);
            return;
        }
        // 404/409 у уже отменённой брони — не авария; остальное — в журнал как ошибка, отменить вручную.
        $context = ['reservation' => $reservationId, 'reason' => $reason, 'response' => $response->describe()];
        if (in_array($response->status, [404, 409], true)) {
            Logger::warning('cancel_failed', $orderId, $context);
        } else {
            Logger::error('cancel_failed', $orderId, $context);
        }
    }

    private static function isSlotDelivery(Order $order, Config $config): bool
    {
        if (!$config->deliveryIds) {
            return true;
        }
        $ids = [];
        if (method_exists($order, 'getDeliveryIdList')) { // Order::getDeliveryIdList — sale ≥ 18.0.0
            $ids = $order->getDeliveryIdList();
        } else {
            foreach ($order->getShipmentCollection() as $shipment) {
                if (!$shipment->isSystem()) {
                    $ids[] = $shipment->getDeliveryId();
                }
            }
        }
        return (bool)array_intersect(array_map('intval', $ids), $config->deliveryIds);
    }

    /** Признак, что форма sale.order.ajax показывала виджет (init.js кладёт BRAVO_SLOTS_UI=Y в форму). */
    private static function checkoutUiWasShown(): bool
    {
        try {
            $request = Application::getInstance()->getContext()->getRequest();
            return $request->getPost('BRAVO_SLOTS_UI') === 'Y';
        } catch (\Throwable $e) {
            return false;
        }
    }

    private static function makeExternalId(int $orderId, Config $config): string
    {
        $bytes = random_bytes(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40); // UUID v4
        $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
        $uuid = vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($bytes), 4));
        return $orderId > 0
            ? sprintf('%s:%d:%s', $config->externalIdPrefix, $orderId, substr($uuid, 0, 8))
            : sprintf('%s:new:%s', $config->externalIdPrefix, $uuid);
    }

    private static function appendManagerComment(Order $order, string $text): void
    {
        $current = trim((string)$order->getField('COMMENTS'));
        $order->setField('COMMENTS', $current === '' ? $text : $current . "\n" . $text);
    }

    /**
     * В OnSaleOrderBeforeSaved текст ошибки берётся из параметров EventResult, только если это экземпляр
     * \Bitrix\Sale\ResultError — иначе покупатель увидит общий текст SALE_EVENT_ON_BEFORE_ORDER_SAVED_ERROR.
     */
    private static function error(string $message, string $code): EventResult
    {
        return new EventResult(EventResult::ERROR, new ResultError($message, $code), 'sale');
    }
}

/* ------------------------------------------------------------------------------------------------
 * Конструктор надува (webtu:inflate_constructor, /local/components/webtu/inflate_constructor/ajax.php)
 * — ОСНОВНОЙ сценарий brav-o.ru. Вызывается из ajax.php конструктора, см. README.md.
 *
 * Формат конструктора: orderDate = "21.12.2026", orderTime = "10:00-11:00",
 * calendar = {dates:[...dd.mm.yyyy], intervals:[...], slots:{"dd.mm.yyyy":["10:00-11:00",...]}, timezone}.
 * ---------------------------------------------------------------------------------------------- */

final class InflateCheckout
{
    /**
     * Добавляет в calendar конструктора слоты сервиса: dates — только дни со свободными слотами,
     * slots — свободные интервалы по датам, intervals — интервалы первой даты (для старого JS).
     * Если сервис недоступен — возвращает calendar без изменений (старые интервалы) и пишет в журнал.
     */
    public static function mergeIntoCalendar(array $calendar, bool $fresh = false): array
    {
        $days = self::fetchDays($fresh);
        if ($days === null) {
            return $calendar;
        }
        $dates = [];
        $slots = [];
        foreach ($days as $day) {
            $dmy = self::ymdToDmy((string)($day['date'] ?? ''));
            if ($dmy === '') {
                continue;
            }
            foreach ((array)($day['slots'] ?? []) as $slot) {
                if (!empty($slot['available']) && isset($slot['hour'])) {
                    $slots[$dmy][] = self::interval((int)$slot['hour']);
                }
            }
            if (!empty($slots[$dmy])) {
                $dates[] = $dmy;
            }
        }
        $calendar['dates'] = $dates;
        $calendar['slots'] = (object)$slots; // {} даже если пусто — JS ждёт объект
        $calendar['intervals'] = $dates ? $slots[$dates[0]] : [];
        $calendar['timezone'] = Config::get()->timezone;
        return $calendar;
    }

    /** Свободен ли слот прямо сейчас (без кеша) — проверка ДО создания заказа, чтобы не плодить отменённые заказы. */
    public static function isAvailable(string $orderDate, string $orderTime): ?bool
    {
        $date = self::dmyToYmd($orderDate);
        $hour = self::parseHour($orderTime);
        $days = self::fetchDays(true);
        if ($date === '' || $hour === null) {
            return false;
        }
        if ($days === null) {
            return null; // сервис недоступен — решение по on_service_error
        }
        foreach ($days as $day) {
            if (($day['date'] ?? '') === $date) {
                foreach ((array)($day['slots'] ?? []) as $slot) {
                    if ((int)($slot['hour'] ?? -1) === $hour) {
                        return !empty($slot['available']);
                    }
                }
            }
        }
        return false;
    }

    /**
     * Бронь сразу ПОСЛЕ создания заказа в ajax.php (у заказа уже есть ID → externalOrderId = ID заказа;
     * повторный вызов для того же заказа идемпотентен).
     * Успех → ID брони и слот пишутся в свойства DELIVERY_SLOT_* (если они есть у типа плательщика).
     * 409/422 → заказ отменяется (CANCELED=Y), вернуть покупателю ошибку и свежий calendar.
     * Сеть/5xx → по on_service_error: 'allow' — заказ остаётся, менеджеру комментарий; 'block' — отмена.
     *
     * @return array{ok:bool, error:?string, message:?string, reservationId:?string, orderCanceled:bool}
     */
    public static function reserveForOrder(Order $order, string $orderDate, string $orderTime): array
    {
        $config = Config::get();
        $result = ['ok' => false, 'error' => null, 'message' => null, 'reservationId' => null, 'orderCanceled' => false];
        $date = self::dmyToYmd($orderDate);
        $hour = self::parseHour($orderTime);
        $orderId = (int)$order->getId();

        if (!$config->isEnabled()) {
            return ['ok' => true] + $result; // интеграция выключена — ничего не делаем
        }
        if ($orderId <= 0 || $date === '' || $hour === null) {
            $result['error'] = 'validation_error';
            $result['message'] = Messages::SLOT_INVALID;
            return $result;
        }

        $response = (new ApiClient($config))->createReservation($date, $hour, (string)$orderId, 'Заказ №' . (string)$order->getField('ACCOUNT_NUMBER'));

        if ($response->isSuccess() && !empty($response->data['id'])) {
            $reservationId = (string)$response->data['id'];
            $slot = OrderSlot::fromOrder($order, $config);
            if ($slot !== null) {
                $slot->setSlot($date, $hour, (string)($response->data['label'] ?? self::interval($hour)));
                $slot->setReservationId($reservationId);
                $slot->setExternalId((string)$orderId);
                $save = Handlers::suspend(static fn() => $order->save());
                if (!$save->isSuccess()) {
                    Logger::error('save_reservation_failed', $orderId, ['reservation' => $reservationId, 'errors' => $save->getErrorMessages()]);
                }
            } else {
                Logger::warning('misconfigured', $orderId, ['message' => 'Нет свойств DELIVERY_SLOT_* — ID брони не сохранён, автоотмена не сработает', 'reservation' => $reservationId]);
            }
            Logger::info('reserved', $orderId, ['reservation' => $reservationId, 'date' => $date, 'hour' => $hour]);
            return ['ok' => true, 'reservationId' => $reservationId] + $result;
        }

        $context = ['date' => $date, 'hour' => $hour, 'response' => $response->describe()];
        $isSlotError = $response->isConflict() || $response->isValidationError();
        if ($isSlotError) {
            Logger::info($response->isConflict() ? 'slot_unavailable' : 'validation_error', $orderId, $context);
            $result['error'] = $response->isConflict() ? 'slot_unavailable' : 'validation_error';
            $result['message'] = $response->isConflict() ? Messages::SLOT_TAKEN : Messages::SLOT_INVALID;
        } else {
            Logger::error('service_error', $orderId, $context);
            if ($config->onServiceError !== 'block') {
                $order->setField('COMMENTS', trim((string)$order->getField('COMMENTS') . "\n"
                    . sprintf(Messages::MANAGER_NOT_RESERVED, $date, self::interval($hour), $response->describe())));
                Handlers::suspend(static fn() => $order->save());
                return ['ok' => true] + $result;
            }
            $result['error'] = 'service_unavailable';
            $result['message'] = Messages::SERVICE_UNAVAILABLE;
        }

        // Слот не получен — заказ отменяем (оплату по нему уже не предлагаем).
        $cancel = $order->setField('CANCELED', 'Y');
        if ($cancel->isSuccess()) {
            $order->setField('REASON_CANCELED', 'Слот доставки ' . $orderDate . ' ' . $orderTime . ' недоступен: ' . $result['error']);
            $result['orderCanceled'] = Handlers::suspend(static fn() => $order->save())->isSuccess();
        }
        return $result;
    }

    /** "21.12.2026" → "2026-12-21"; '' если формат неверный. */
    public static function dmyToYmd(string $dmy): string
    {
        $dt = \DateTimeImmutable::createFromFormat('!d.m.Y', trim($dmy));
        return ($dt && $dt->format('d.m.Y') === trim($dmy)) ? $dt->format('Y-m-d') : '';
    }

    public static function ymdToDmy(string $ymd): string
    {
        $dt = \DateTimeImmutable::createFromFormat('!Y-m-d', $ymd);
        return ($dt && $dt->format('Y-m-d') === $ymd) ? $dt->format('d.m.Y') : '';
    }

    /** "10:00-11:00" | "10:00–11:00" | "10:00" | "10" → 10; null, если не распознано. */
    public static function parseHour(string $orderTime): ?int
    {
        if (!preg_match('/^\s*(\d{1,2})(?::00)?(?:\s*[-–]\s*\d{1,2}:\d{2})?\s*$/u', $orderTime, $m)) {
            return null;
        }
        $hour = (int)$m[1];
        return $hour >= 0 && $hour <= 23 ? $hour : null;
    }

    /** 10 → "10:00-11:00" (дефис, как в текущих интервалах конструктора). */
    public static function interval(int $hour): string
    {
        return sprintf('%02d:00-%02d:00', $hour, ($hour + 1) % 24);
    }

    /** days[] из GET /api/v1/slots; null — сервис недоступен. Кеш Bitrix\Main\Data\Cache на slots_cache_ttl сек. */
    private static function fetchDays(bool $fresh): ?array
    {
        $config = Config::get();
        if (!$config->isEnabled()) {
            return null;
        }
        $load = static function () use ($config): ?array {
            $response = (new ApiClient($config))->getSlots();
            if ($response->status !== 200 || !isset($response->data['days']) || !is_array($response->data['days'])) {
                Logger::error('slots_fetch_failed', 'calendar', ['response' => $response->describe()]);
                return null;
            }
            return $response->data['days'];
        };
        if ($fresh || $config->slotsCacheTtl <= 0 || !class_exists('\Bitrix\Main\Data\Cache')) {
            return $load();
        }
        $cache = \Bitrix\Main\Data\Cache::createInstance();
        if ($cache->initCache($config->slotsCacheTtl, 'bravo_slots_days', '/bravo_slots')) {
            $vars = $cache->getVars();
            return is_array($vars) ? $vars : null;
        }
        $days = $load();
        if ($days !== null && $cache->startDataCache()) {
            $cache->endDataCache($days);
        }
        return $days;
    }
}

/* ------------------------------------------------------------------------------------------------
 * Регистрация обработчиков (вызывается из init.php)
 * ---------------------------------------------------------------------------------------------- */

final class Integration
{
    private static bool $registered = false;

    public static function register(): void
    {
        if (self::$registered) {
            return;
        }
        self::$registered = true;

        $em = EventManager::getInstance();

        // D7-события sale: обработчик получает \Bitrix\Main\Event → addEventHandler.
        $em->addEventHandler('sale', 'OnSaleOrderBeforeSaved', [Handlers::class, 'onOrderBeforeSaved']);
        $em->addEventHandler('sale', 'OnSaleOrderSaved', [Handlers::class, 'onOrderSaved']);
        $em->addEventHandler('sale', 'OnSaleOrderCanceled', [Handlers::class, 'onOrderCanceled']);
        $em->addEventHandler('sale', 'OnSaleStatusOrderChange', [Handlers::class, 'onOrderStatusChange']);

        // События компонента sale.order.ajax вызываются через ExecuteModuleEventEx с аргументами по ссылке
        // → addEventHandlerCompatible (так рекомендует документация для событий «классического» вида).
        $em->addEventHandlerCompatible('sale', 'OnSaleComponentOrderJsData', [Handlers::class, 'onComponentJsData']);
        $em->addEventHandlerCompatible('sale', 'OnSaleComponentOrderShowAjaxAnswer', [Handlers::class, 'onComponentAjaxAnswer']);
    }
}
