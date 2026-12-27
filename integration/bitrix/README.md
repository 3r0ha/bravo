# Bravo Slots → 1С-Битрикс: установка

Готовый к адаптации код, который подключает brav-o.ru к сервису слотов доставки (`https://slots.example.ru`).
Подробное обоснование и ссылки на документацию: `docs/research/03-bitrix-integration.md`.

Покупатель на brav-o.ru может оформить заказ двумя путями, и код поддерживает оба:

| Сценарий | Где | Как бронируем |
|---|---|---|
| **А. Конструктор надува** (основной) | `webtu:inflate_constructor`, `/local/components/webtu/inflate_constructor/ajax.php` | слоты сервиса попадают в `calendar`; бронь создаётся **сразу после** создания заказа, `externalOrderId` = ID заказа; при 409 заказ отменяется, покупатель видит ошибку |
| **Б. Обычная корзина** | `bitrix:sale.order.ajax` на `/order/` | бронь в `OnSaleOrderBeforeSaved` **до** записи заказа; при 409 заказ не создаётся |
| Оба | D7-события `sale` | отмена заказа или «отменяющий» статус → `POST /reservations/{id}/cancel`; смена слота менеджером в админке → новая бронь, старая отменяется |

## Состав

```
local/php_interface/include/bravo_slots.php   классы Config, ApiClient, OrderSlot, Handlers, InflateCheckout, Integration
local/php_interface/init.snippet.php          3 строки для /local/php_interface/init.php
local/js/bravo_slots/init.js                  монтирование jQuery-виджета в sale.order.ajax (только сценарий Б)
```

Проверка: `php -l` на PHP 8.3 и 8.0 проходит. Smoke-тест на заглушках классов Битрикса прогнан: 24 сценария (201, 409, 422, сетевая ошибка с повтором, компенсация, смена слота, отмена, снятие отмены, календарь). **На реальном Битриксе код не запускался.**

## Шаг 1. Свойства заказа

Админка: **Магазин → Настройки → Свойства заказа → Добавить**. Свойства создаются отдельно для **каждого типа плательщика**, через который оформляют доставку (физ. и юр. лицо). Символьные коды у всех типов одинаковые, ID получатся разные.

| Название | Символьный код | Тип | Служебное | Обязательное |
|---|---|---|---|---|
| Дата слота доставки | `DELIVERY_SLOT_DATE` | Строка | **Да** | Нет |
| Час слота доставки | `DELIVERY_SLOT_HOUR` | Строка | **Да** | Нет |
| Слот доставки | `DELIVERY_SLOT_LABEL` | Строка | **Да** | Нет |
| ID брони слота | `DELIVERY_SLOT_RESERVATION_ID` | Строка | **Да** | Нет |
| Ключ брони (необязательно) | `DELIVERY_SLOT_EXTERNAL_ID` | Строка | **Да** | Нет |

- «Служебное» (UTIL) значит «используется только в административной части». Шаблон `sale.order.ajax` такие свойства не рисует. Компонент при этом всё равно принимает их значения из полей `ORDER_PROP_<ID>` формы, а `init.js` эти поля создаёт сам.
- «Обязательное» оставьте **выключенным**: обязательность проверяет наш обработчик, и только когда виджет действительно показывался.
- На вкладке «Привязка свойства» можно привязать свойства к службам курьерской доставки. Тогда у заказов с самовывозом этих свойств не будет вовсе.
- ID свойств и служб доставки понадобятся для настроек (шаг 3).

## Шаг 2. Файлы

1. Скопируйте `local/php_interface/include/bravo_slots.php` в `/local/php_interface/include/bravo_slots.php` на сайте.
2. Допишите содержимое `local/php_interface/init.snippet.php` в `/local/php_interface/init.php`. Если файла нет, создайте его.
3. Только для сценария Б: скопируйте `local/js/bravo_slots/init.js` в `/local/js/bravo_slots/init.js`.

## Шаг 3. Настройки

**Секреты** храните в `/bitrix/.settings_extra.php`. В main ≥ 24.100 можно и в `/local/.settings_extra.php`. В git и в БД ключ не попадает. Секцию из этого файла можно менять только вручную.

```php
<?php
return [
    // ...существующие секции, если есть...
    'bravo_slots' => [
        'value' => [
            'api_base_url'      => 'https://slots.example.ru', // для запросов сервер→сервер (можно внутренний адрес)
            'public_base_url'   => 'https://slots.example.ru', // для браузера (виджет, GET /api/v1/slots)
            'api_key'           => '***',                      // Bearer-ключ
            'delivery_ids'      => '2,3',                      // ID курьерских служб доставки ('' — любые)
            'cancel_status_ids' => '',                         // статусы, освобождающие слот, напр. 'OT'
            'on_service_error'  => 'allow',                    // 'allow' — сохранить заказ без брони; 'block' — ошибка
        ],
        'readonly' => true,
    ],
];
```

Вместо этого файла можно задать переменные окружения `BRAVO_SLOTS_API_BASE_URL`, `BRAVO_SLOTS_PUBLIC_BASE_URL`, `BRAVO_SLOTS_API_KEY`. У них наивысший приоритет. Для PHP-FPM нужен `env[...]` в конфиге пула или `clear_env = no`.

**Несекретные параметры** можно менять через «Настройки → Инструменты → Командная PHP-строка»:

```php
\Bitrix\Main\Config\Option::set('bravo.slots', 'delivery_ids', '2,3');
\Bitrix\Main\Config\Option::set('bravo.slots', 'require_slot', 'Y');
\Bitrix\Main\Config\Option::set('bravo.slots', 'mount_after', '#bx-soa-delivery');
```

Порядок приоритета: env → `.settings_extra.php` → `b_option` → значения по умолчанию. Остальные ключи описаны в классе `Config`: `connect_timeout` = 2 с, `stream_timeout` = 5 с, `retries` = 1, `retry_missing_on_update`, `timezone`, `before_saved_new_orders`, `slots_cache_ttl` = 20 с, `code_*`.

## Шаг 4А. Конструктор надува: правки в `webtu:inflate_constructor`

Код компонента пишет подрядчик (webtu), и мы его не видели. Ниже показано, **куда** вставить вызовы. Имена переменных подставьте по месту.

**`ajax.php`: везде, где в ответ кладётся `calendar`** (ветка `action=quote`, ответ на оформление, inline-JSON в шаблоне):

```php
$calendar = \Bravo\Slots\InflateCheckout::mergeIntoCalendar($calendar);
// → dates: только дни со свободными слотами; slots: {"21.12.2026": ["10:00-11:00", ...]};
//   intervals: слоты первой даты (для старого JS). Если сервис недоступен, calendar не меняется.
```

**`ajax.php`: ветка оформления (без `action`)**, только при `orderDelivery === 'city'`:

```php
$orderDate = (string)$request->getPost('orderDate'); // "21.12.2026"
$orderTime = (string)$request->getPost('orderTime'); // "10:00-11:00"

// (1) ДО создания заказа — дешёвая проверка, чтобы не плодить отменённые заказы
if (\Bravo\Slots\InflateCheckout::isAvailable($orderDate, $orderTime) === false) {
    echo json_encode([
        'errors'   => ['orderTime' => 'Выбранное время уже занято, выберите другое'],
        'missed'   => ['orderTime'],
        'calendar' => \Bravo\Slots\InflateCheckout::mergeIntoCalendar($calendar, true),
    ]);
    die();
}

// ... существующий код создаёт заказ: $order->save() ...

// (2) СРАЗУ после успешного $order->save() и ДО ответа с редиректом на /assist/
$slot = \Bravo\Slots\InflateCheckout::reserveForOrder($order, $orderDate, $orderTime);
if (!$slot['ok']) { // 409/422 (или сбой сервиса при on_service_error=block); заказ уже отменён
    echo json_encode([
        'errors'   => ['orderTime' => $slot['message']],
        'missed'   => ['orderTime'],
        'calendar' => \Bravo\Slots\InflateCheckout::mergeIntoCalendar($calendar, true),
    ]);
    die();
}
```

Формат ошибки `errors` / `missed` / `calendar` взят из разбора фронтенда (`docs/research/01-site-analysis.md`, §2.7 и §5.2). Проверьте его по коду `ajax.php`.

**`delivery.js` и `template.php`: около 10 строк**, чтобы показывать интервалы выбранной даты. Список дат datepicker уже берёт из `calendar.dates`.

```js
// delivery.js: метод, а не геттер (mixin подмешивается через ...spread)
getCityIntervals() {
    const c = this.deliveryCalendar || {};
    return (c.slots && c.slots[this.orderDate]) || c.intervals || [];
},
// в setCityCalendar(): вместо this.deliveryCalendar.intervals
if (!this.getCityIntervals().includes(this.orderTime)) this.orderTime = this.getCityIntervals()[0] || null;
// в initDeliveryCheckout(): при смене даты подобрать доступный слот
this.$watch('orderDate', () => {
    if (this.orderDelivery === 'city' && !this.getCityIntervals().includes(this.orderTime)) {
        this.orderTime = this.getCityIntervals()[0] || null;
    }
});
```

```html
<!-- template.php: <select name="orderTime"> -->
<template x-for="interval in getCityIntervals()" :key="interval"> … </template>
```

Есть альтернатива: смонтировать наш виджет вместо `<select>` и писать выбор в модель Alpine. Сервер при этом всё равно должен отдавать `calendar` со слотами, иначе datepicker не пустит даты.

```js
$('#bravo-slots').bravoSlots({ apiBase: 'https://slots.example.ru',
    dateInput: '#bs-date', hourInput: '#bs-hour', labelInput: '#bs-label' });
$(document).on('bravoslots:change', function (e, s) {
    const c = Alpine.$data(document.getElementById('inflate_constructor'));
    const pad = (n) => String(n).padStart(2, '0');
    c.orderDate = s.date.split('-').reverse().join('.');               // 2026-12-21 → 21.12.2026
    c.orderTime = pad(s.hour) + ':00-' + pad((s.hour + 1) % 24) + ':00'; // 10 → 10:00-11:00
});
```

Почему сценарий А бронирует **после** создания заказа: у заказа уже есть ID, и он идёт в `externalOrderId` (`"12345"`, как в контракте). Связь «бронь ↔ заказ» получается однозначной, а повторный запрос для того же заказа идемпотентен. Гонку при 409 закрывают предварительная проверка (1) и отмена заказа в `reserveForOrder()`. Оплата идёт после создания заказа (`/assist/`), поэтому слот держится до оплаты и освобождается при отмене заказа (шаг 5).

## Шаг 4Б. `sale.order.ajax` (`/order/`): ничего править не нужно

Обработчик `OnSaleComponentOrderJsData` сам выводит на странице оформления `window.BRAVO_SLOTS_CONFIG` (ID свойств по типам плательщика, службы доставки, публичный URL API, без ключа) и подключает `/local/js/bravo_slots/init.js`. Скрипт:

- вставляет контейнер `#bravo-slots-root` после `#bx-soa-delivery` (`mount_after`) и монтирует `$(…).bravoSlots({...})`. Скрипт виджета грузится динамически, один раз;
- держит выбор в JS и пишет его в скрытые поля `ORDER_PROP_<ID>` и маркер `BRAVO_SLOTS_UI=Y`. Если свойства не служебные, пишет в поля шаблона и скрывает строки `[data-property-id-row]`;
- переживает перерисовки: `BX.addCustomEvent('onAjaxSuccess')`, `BX.Event.EventEmitter.subscribe('BX.Sale.OrderAjaxComponent:onBeforeSendRequest')` (там же блокирует отправку без слота) и `MutationObserver` как запасной вариант;
- после 409 пересоздаёт виджет, чтобы он заново запросил свободные слоты, и показывает «Выбранное время уже занято, выберите другое». Серверная ошибка выводится и в общий блок ошибок компонента.

Если `/order/` использует свой шаблон `sale.order.ajax`, сравните его `order_ajax.js` с `.default`. Если в нём нет `onBeforeSendRequest`, `#bx-soa-delivery` и `getSelectedDelivery`, работают запасные пути (DOM и MutationObserver), а обязательность проверяет только сервер. Ручное подключение без автоподключения: `auto_inject_assets = N` и в `template.php` вызвать `\Bravo\Slots\Handlers::injectAssets();`.

## Шаг 5. Отмена слота: работает автоматически в обоих сценариях

- `OnSaleOrderCanceled`: заказ отменён (в том числе перед удалением) → `POST /api/v1/reservations/{id}/cancel`.
- `OnSaleStatusOrderChange`: переход в статус из `cancel_status_ids` → то же.
- Снятие отмены или смена даты и часа в админке → новая бронь в `OnSaleOrderBeforeSaved`. Старая бронь отменяется только после успешной записи заказа. Если слот занят, сохранение блокируется с ошибкой.
- **Неоплаченные заказы** слот не освобождают, пока заказ не отменён. Если сейчас их никто не отменяет, нужен агент или правило. Это открытый вопрос.

## Шаг 6. Проверка

1. Создайте тестовый заказ с доставкой. В свойствах заказа (админка) должны появиться дата, час, слот и ID брони. В «Настройки → Инструменты → Журнал событий» должна появиться запись `BRAVO_SLOTS_RESERVED`.
2. Займите тот же слот в сервисе и оформите ещё раз. Ожидаемо: сообщение «Выбранное время уже занято, выберите другое». В сценарии А заказ будет отменён, в сценарии Б не создастся.
3. Отмените заказ. Ожидаемо: запись `BRAVO_SLOTS_CANCELLED`, бронь в сервисе в статусе `cancelled`.
4. Остановите сервис и оформите заказ. При `on_service_error=allow` заказ создастся с пометкой в комментарии менеджера и записью `BRAVO_SLOTS_SERVICE_ERROR`.

## CORS / CSP / сеть

- `GET /api/v1/slots` вызывается из браузера (виджет). Сервис должен отвечать `Access-Control-Allow-Origin: https://brav-o.ru` (плюс `www.`, если используется) и `Vary: Origin`.
- Бронь и отмена идут только сервер→сервер. Ключ в браузер не попадает, CORS для них не нужен. Можно ограничить доступ по IP сервера Битрикса.
- CSP на brav-o.ru сейчас только `upgrade-insecure-requests` (заголовок от 19.12.2026), внешние скрипты не ограничены. Если CSP ужесточат, добавьте `https://slots.example.ru` в `script-src` и `connect-src`.
- «Веб-антивирус» модуля «Проактивная защита» вырезает подозрительные фрагменты из HTML. `init.js` подключает виджет динамически, не тегом в HTML. Если подключаете `<script src>` вручную, добавьте его на вкладку «Исключения».
- Сервер Битрикса должен иметь исходящий HTTPS-доступ к сервису: файрвол, DNS, CA-сертификаты (`HttpClient` проверяет SSL).
