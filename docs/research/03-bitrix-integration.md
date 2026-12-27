# 03. Интеграция 1С-Битрикс (brav-o.ru) с сервисом слотов доставки

- Дата: 19.12.2026. Код: `integration/bitrix/` (установка по шагам — в `integration/bitrix/README.md`).
- Метки: **[док]** — официальная документация (ссылка в «Источниках»); **[ядро]** — проверено чтением исходников ядра (публичное зеркало `bitrix-core-business`, версии sale 20.700 и 25.750; на сайте стоит перепроверить grep'ом, команды в конце); **[сайт]** — видно на brav-o.ru; **[предположение]**.
- Код не запускался на реальном Битрикс. Он проверен `php -l` (PHP 8.3 и 8.0), `node --check` и smoke-тестом на заглушках классов (24 сценария).

## 0. Коротко

1. **Основной путь заказа доставки на brav-o.ru — конструктор надува** `webtu:inflate_constructor`. Он работает через собственный `ajax.php` и не использует `sale.order.ajax` (`01-site-analysis.md`). Поэтому основной рецепт такой: правки в `ajax.php` конструктора плюс около 10 строк в `delivery.js`. Рецепт для `sale.order.ajax` (`/order/`, обычная корзина) тоже готов: подключается без правок шаблона. **[сайт]**
2. **Когда бронировать:**
   - Конструктор: бронировать **сразу после** создания заказа. В `externalOrderId` идёт настоящий ID заказа, повторный запрос для того же заказа идемпотентен. Перед созданием заказа выполняется дешёвая проверка `GET /slots`. При 409 заказ отменяется, покупатель получает ошибку и свежий календарь.
   - `sale.order.ajax`: бронировать **до** записи заказа в `OnSaleOrderBeforeSaved` с временным ключом (`brav-o:new:<uuid>`). При 409 заказ не создаётся, покупатель видит «Выбранное время уже занято, выберите другое». Если бронь создана, а заказ не записался, она отменяется (компенсация).
   - Обоснование — §2.
3. **Страховка для обоих путей — D7-события `sale`.** `OnSaleOrderCanceled` и `OnSaleStatusOrderChange` отменяют бронь. Смена слота или снятие отмены в админке приводит к новой брони в `OnSaleOrderBeforeSaved`, старая отменяется в `OnSaleOrderSaved`.
4. **Свойства заказа** `DELIVERY_SLOT_DATE/HOUR/LABEL/RESERVATION_ID` (+ необязательное `EXTERNAL_ID`) делаются **служебными** (UTIL). Шаблон оформления их не рисует, но значения из `ORDER_PROP_<id>` компонент принимает. **[ядро]**
5. **Настройки:** ключ хранится в `.settings_extra.php` или в переменной окружения, несекретные параметры — в `b_option` (`bravo.slots`).

## 1. Свойства заказа и форма оформления

**Создание.** Свойства создаются в админке: «Магазин → Настройки → Свойства заказа», отдельно для каждого типа плательщика. Тип «Строка». «Служебное» означает «используется только в административной части». Привязка к службам доставки задаётся на вкладке «Привязка свойства». **[док]** Таблица полей — в README, шаг 1.

**Почему «Служебное», а не обычное скрытое свойство.** **[ядро]**
- `sale.order.ajax` берёт значения `ORDER_PROP_<ID>` из запроса для **всех** свойств типа плательщика, служебных тоже. Это `getFullPropertyList()` с фильтром только по `PERSON_TYPE_ID` и `getPropertyValuesFromRequest()`. Затем вызывается `setValuesFromPost()`.
- Служебные свойства удалены из `JS_DATA` (шаблон их не рисует) и пропускаются при проверке обязательности.
- Значит, `init.js` может держать свои скрытые поля `ORDER_PROP_<ID>` вне перерисовываемых блоков. Прятать строки CSS-хаками и бороться с клиентской валидацией шаблона не нужно.
- Обратная сторона: **любое** свойство можно подменить из браузера. Поэтому для новых заказов сервер игнорирует присланный `RESERVATION_ID`, а `LABEL` перезаписывает ответом сервиса.

**Перерисовки `sale.order.ajax`.** Что используется (шаблон `.default`, `order_ajax.js`):

| Механизм | Что это | Статус |
|---|---|---|
| `BX.Sale.OrderAjaxComponent.result` | `= $arResult['JS_DATA']` при инициализации и в каждом AJAX-ответе | **[ядро]** |
| `getSelectedPersonType()`, `getSelectedDelivery()` | методы компонента | **[ядро]** |
| `BX.ajax.prepareForm(форма целиком)` | так сериализуют форму и `refreshOrderAjax`, и `saveOrderAjax`; disabled-поля пропускаются | **[ядро]** |
| `BX.Event.EventEmitter.emit('BX.Sale.OrderAjaxComponent:onBeforeSendRequest', {action, actionData, cancel})` | срабатывает **до** сериализации; `cancel = true` отменяет отправку. Не документировано, но есть в sale ≥ 20.700 | **[ядро]** |
| `BX.addCustomEvent('onAjaxSuccess', fn)` | короткая форма без объекта ловит событие любого объекта | **[док]** |
| `BX.ajax` вызывает `onAjaxSuccess` **после** `onsuccess` | то есть после `refreshOrder()` | **[ядро]** |

Ошибки `Order::save()` попадают в `ERROR.MAIN`, их показывает общий блок ошибок. **[ядро]**

Если на `/order/` свой шаблон (копия старого `.default`), этих хуков может не быть. На этот случай есть `MutationObserver`, а обязательность слота проверяет только сервер.

**Подключение без правки шаблона.** Используется событие компонента `OnSaleComponentOrderJsData(&$arResult, &$arParams)` (с 16.0.23) **[док]**. В обработчике `Asset::addString()` выводит конфиг, а `Asset::addJs()` подключает `init.js`. Обработчик регистрируется через `addEventHandlerCompatible`: события «классического» вида получают аргументы по ссылке **[док]**. Признак 409 для JS добавляется в ответ через `OnSaleComponentOrderShowAjaxAnswer(&$result)` **[док]**.

## 2. Серверная часть и проблема «у заказа ещё нет ID»

**Факты про `Order::save()`** **[ядро]**, порядок вызовов:

| Шаг | Что происходит | Влияние на интеграцию |
|---|---|---|
| 1 | `isNew` (по `ID == 0`) | — |
| 2 | `OnSaleOrderBeforeSaved` | на ERROR — **выход без записи** |
| 3 | `verify()` | ошибки идут только в warnings |
| 4 | `add()` / `update()` | — |
| 5 | сохранение сущностей | — |
| 6 | `OnSaleOrderSaved` | параметры `ENTITY`, `IS_NEW`, `IS_CHANGED`, `VALUES` |
| 7 | отложенные события | `OnSaleOrderCanceled` (при **любом** изменении `CANCELED`), `OnSaleStatusOrderChange` (`ENTITY`, `VALUE`, `OLD_VALUE`) |

Ещё два факта:
- **Текст ошибки.** Свой текст из `OnSaleOrderBeforeSaved` показывается, только если параметр `EventResult` — экземпляр `\Bitrix\Sale\ResultError`. Иначе покупатель видит общий `SALE_EVENT_ON_BEFORE_ORDER_SAVED_ERROR`. Нужный вызов: `new EventResult(EventResult::ERROR, new ResultError($msg, $code), 'sale')`.
- **Удаление заказа.** `Order::delete()` сначала ставит `CANCELED=Y` и сохраняет заказ. Поэтому удаление покрыто обработчиком отмены.

Официально задокументированы: `ENTITY`/`VALUES` у BeforeSaved, `IS_NEW` у Saved («для избежания зацикливания»), отложенный характер `OnSaleOrderCanceled` и `OnSaleStatusOrderChange` **[док]**.

**Варианты:**

| | Бронь в `BeforeSaved` с временным ключом | Бронь после создания заказа (ID известен) |
|---|---|---|
| 409 у покупателя | заказ не создаётся, ошибка в форме | заказ уже создан: его надо отменить и вернуть ошибку |
| `externalOrderId` | `brav-o:new:<uuid>` (не номер заказа; связь хранится в свойствах заказа) | ID заказа, как в контракте |
| Сбой записи заказа после брони | компенсация: shutdown-функция отменяет «осиротевшую» бронь | не бывает |
| Где применимо | `sale.order.ajax` (код компонента не трогаем) | конструктор (свой `ajax.php`, ответ полностью под нашим контролем) |

**Выбор.**
- **Конструктор (основной путь):** бронь после создания заказа. В `ajax.php` ответ покупателю формируем сами, поэтому отменить заказ и вернуть ошибку со свежим календарём просто. Гонку сужает проверка доступности перед созданием заказа. Настоящий `externalOrderId` упрощает сверку и работу операторов.
- **`sale.order.ajax`:** бронь в `BeforeSaved`. Это единственный способ показать 409 в форме без отменённых заказов, не правя компонент.
- Двойной брони нет: `InflateCheckout` сохраняет заказ внутри `Handlers::suspend()`, и логика брони в BeforeSaved пропускается. Есть и флаг `before_saved_new_orders=N`.

**Надёжность.**
- `HttpClient`: `socketTimeout` 2 с, `streamTimeout` 5 с, один повтор с **тем же** `externalOrderId` при сетевой ошибке или 502/503/504 (идемпотентность). `post()`/`get()` возвращают `false` только при сетевой ошибке; `getError()` отдаёт массив «код ⇒ сообщение» **[док]**. Bearer-заголовок ставится через `setHeader`, потому что `setAuthorization()` умеет только Basic **[док]**.
- Недоступность сервиса регулирует `on_service_error`. При `allow` (по умолчанию) заказ сохраняется без брони, с пометкой в комментарии менеджера. Позже, при любом сохранении заказа (дата в будущем), бронь пробуется ещё раз. При `block` покупатель видит ошибку.
- Ошибки интеграции (исключения) оформление не ломают. Всё пишется в «Журнал событий» (`CEventLog::Add`, тип `BRAVO_SLOTS_*`).
- «Фоновые» сохранения (обмен с 1С, оплата) не блокируются. Ошибку получает только тот, кто сам поменял слот.

**Версии.**
- D7-события заказа есть с перехода на «новое ядро» (sale 16.x).
- `getDeliveryIdList()` — с 18.0.0 **[док]**, для старых версий есть запасной обход отгрузок.
- `getItemByOrderPropertyCode()` есть в «Работе со свойствами заказа» **[док]**, для старых версий есть перебор с `getField('CODE')`.
- `HttpClient` в main ≥ 23.0 работает в PSR-18 режиме; опции таймаутов поддерживаются в обоих режимах **[док]**.
- `Application::isUtfMode()` в актуальном ядре всегда `true`: только UTF-8 **[ядро]**.
- Старый API (`CSaleOrder`, `OnBeforeOrderAdd`) не используется.

## 3. Отмена

- **`OnSaleOrderCanceled`** (если `isCanceled()`). Вызывается `cancel` для `RESERVATION_ID`. Свойство не очищается: событие приходит изнутри `save()`, и повторный `save()` даст рекурсию (`isSaveExecuting`) **[ядро]**.
- **`OnSaleStatusOrderChange`** — для статусов из `cancel_status_ids`. Внутри запроса работает дедупликация.
- **Снятие отмены** определяется по `VALUES['CANCELED']==='Y'` в BeforeSaved и даёт новую бронь.
- **Неоплаченные заказы** (оплата после создания, `/assist/`) слот держат до отмены. Нужно правило автоотмены (агент) или TTL на стороне сервиса — открытый вопрос.

## 4. Конфигурация, CORS, CSP

- **`.settings_extra.php`** в `/bitrix/` или `/local/`; `/local/` — с main 24.100, если файлы есть в обеих папках, берётся `/local/`. Секция заменяет одноимённую секцию `.settings.php` целиком. `Configuration::getValue()` его учитывает **[док]**. Сюда кладём ключ.
- **Переменные окружения** `BRAVO_SLOTS_*` имеют наивысший приоритет.
- **`Option::get('bravo.slots', …)`** — для несекретного. Модуль не обязан быть установлен: значения хранятся в `b_option` **[док]**, **[ядро]**.
- **CORS.** Нужен только для `GET /api/v1/slots`: `Access-Control-Allow-Origin: https://brav-o.ru` и `Vary: Origin`. Бронь и отмена — сервер→сервер, ключ в браузер не попадает.
- **CSP.** Сейчас только `upgrade-insecure-requests` (сайт за DDoS-Guard) **[сайт]**. При ужесточении нужны `script-src` и `connect-src https://slots.example.ru`.
- **«Веб-антивирус»** проактивной защиты вырезает подозрительные фрагменты HTML; исключения задаются на вкладке «Исключения» **[док]**. `init.js` грузит виджет динамически.

## 5. Наблюдения о сайте **[сайт]**

- Шаблон сайта `bravo` (`/bitrix/cache/js/s1/bravo/…`), ассеты в `/local/templates/.default/`. jQuery 3.2.1 лежит в template-бандле в `<head>`.
- Ядро обновлялось в ноябре 2026 (mtime `core.min.js`), значит версии main/sale современные.
- В корзине `PATH_TO_ORDER: '/order/'`. При пустой корзине `/order/` редиректит на `/catalog/`. Шаблон `sale.order.ajax` на `/order/` не видели: в корзину ничего не клали.

## 6. Открытые вопросы (нужны данные сайта)

1. ID свойств `DELIVERY_SLOT_*` после создания (по каждому типу плательщика) и какой тип плательщика у заказов конструктора. Пишет ли конструктор дату и интервал в свои свойства и с какими кодами (оставить их или заменить нашими).
2. ID курьерских служб доставки (`delivery_ids`), «отменяющие» статусы (`cancel_status_ids`). Отменяются ли сейчас неоплаченные заказы надува и через сколько.
3. Код `/local/components/webtu/inflate_constructor/ajax.php`: где создаётся заказ, как строится `calendar`, точный формат ошибок (`errors` / `missed` — предположение из `01-site-analysis.md`).
4. Имя шаблона `sale.order.ajax` на `/order/` и есть ли в его `order_ajax.js` `onBeforeSendRequest` и `#bx-soa-delivery`.
5. API виджета: умеет ли он принимать начальное значение и обновлять слоты без пересоздания, на каком элементе вызывает `bravoslots:change`.
6. Сервис: ответ на повторную отмену (200 или 409/404); нужен ли TTL на брони без оплаты; слоты общие или по складам (`STORE_ID` 1/19/18).
7. `on_service_error`: что важнее бизнесу — не терять заказы (`allow`) или не продавать слот без брони (`block`).

## 7. Как перепроверить «[ядро]» на своей установке

```bash
grep -n "instanceof ResultError" bitrix/modules/sale/lib/orderbase.php        # текст ошибки из BeforeSaved
grep -n "EVENT_ON_ORDER_CANCELED\|'OLD_VALUE'" bitrix/modules/sale/lib/orderbase.php
grep -n "function getFullPropertyList" -A12 bitrix/components/bitrix/sale.order.ajax/class.php  # UTIL не фильтруется
grep -n "onBeforeSendRequest\|getAllFormData" local/templates/*/components/bitrix/sale.order.ajax/*/order_ajax.js \
     bitrix/components/bitrix/sale.order.ajax/templates/.default/order_ajax.js
```

## Источники

**Официальная документация (dev.1c-bitrix.ru / docs.1c-bitrix.ru):**

Модуль sale — события и работа с заказом:
- События сохранения заказа: OnSaleOrderBeforeSaved (`ENTITY`, `VALUES`) и OnSaleOrderSaved (`IS_NEW`) — https://dev.1c-bitrix.ru/api_d7/bitrix/sale/events/order_saved.php
- Отложенные события OnSaleOrderCanceled, OnSaleStatusOrderChange, OnSaleBeforeOrderDelete — https://dev.1c-bitrix.ru/api_d7/bitrix/sale/events/order_special.php
- События компонента sale.order.ajax (OnSaleComponentOrderJsData, OnSaleComponentOrderShowAjaxAnswer и др., версии 16.0.23–16.0.28) — https://dev.1c-bitrix.ru/api_d7/bitrix/sale/events/event_sale_order_ajax.php
- Работа со значениями свойств (getPropertyCollection, getItemByOrderPropertyCode, setValue, сохранение только через Order::save) — https://dev.1c-bitrix.ru/api_d7/bitrix/sale/technique/property.php
- Свойства заказа (Property::getList, привязка к службам доставки) — https://dev.1c-bitrix.ru/api_d7/bitrix/sale/technique/order_property.php
- Order::getDeliveryIdList (с 18.0.0) — https://dev.1c-bitrix.ru/api_d7/bitrix/sale/classes/order/getdeliveryidlist.php
- OrderBase::isCanceled — https://dev.1c-bitrix.ru/api_d7/bitrix/sale/classes/orderbase/iscanceled.php
- OrderBase::save — https://dev.1c-bitrix.ru/api_d7/bitrix/sale/classes/orderbase/save.php
- OrderBase::getPropertyCollection — https://dev.1c-bitrix.ru/api_d7/bitrix/sale/classes/orderbase/getpropertycollection.php
- PropertyValueCollectionBase::getItemByOrderPropertyId (с 18.0.0) — https://dev.1c-bitrix.ru/api_d7/bitrix/sale/classes/propertyvaluecollectionbase/getitembyorderpropertyid.php
- Форма свойства заказа («Служебное», «Привязка свойства») — https://dev.1c-bitrix.ru/user_help/store/sale/settings/order_props/sale_order_props_edit.php

Главный модуль — события:
- События: addEventHandler в init.php, EventResult, addEventHandlerCompatible — https://docs.1c-bitrix.ru/pages/framework/events.html
- EventManager: addEventHandler и addEventHandlerCompatible — https://docs.1c-bitrix.ru/pages/api-reference/main/event-manager/index.html
- EventResult (константы SUCCESS/ERROR) — https://docs.1c-bitrix.ru/api/classes/Bitrix-Main-EventResult.html

Главный модуль — HttpClient:
- Обзор, PSR-18 с main 23.0 — https://dev.1c-bitrix.ru/api_d7/bitrix/main/web/httpclient/index.php
- Конструктор: socketTimeout 30, streamTimeout 60 по умолчанию — https://dev.1c-bitrix.ru/api_d7/bitrix/main/web/httpclient/__construct.php
- post — https://dev.1c-bitrix.ru/api_d7/bitrix/main/web/httpclient/post.php
- get — https://dev.1c-bitrix.ru/api_d7/bitrix/main/web/httpclient/get.php
- Legacy-режим — https://dev.1c-bitrix.ru/api_d7/bitrix/main/web/httpclient/legacy.php
- Сигнатуры и возвращаемые типы — https://docs.1c-bitrix.ru/api/classes/Bitrix-Main-Web-HttpClient.html

Главный модуль — настройки, ассеты, кеш, журнал:
- Option::get — https://dev.1c-bitrix.ru/api_d7/bitrix/main/config/option/get.php
- Option::set — https://dev.1c-bitrix.ru/api_d7/bitrix/main/config/option/set.php
- Configuration::getValue — https://dev.1c-bitrix.ru/api_d7/bitrix/main/config/configuration/getvalue.php
- Конфигурация ядра (.settings.php, .settings_extra.php, /local/ с main 24.100) — https://docs.1c-bitrix.ru/pages/framework/settings.html
- Asset::addJs, Asset::addString — https://docs.1c-bitrix.ru/api/classes/Bitrix-Main-Page-Asset.html
- Data\Cache — https://dev.1c-bitrix.ru/api_d7/bitrix/main/data/cache/index.php
- CEventLog::Add — https://dev.1c-bitrix.ru/api_help/main/reference/ceventlog/add.php

JS-библиотека и безопасность:
- Кастомные события BX — https://dev.1c-bitrix.ru/api_help/js_lib/kernel/castom_events/index.php
- BX.addCustomEvent (короткая форма — глобальный обработчик) — https://dev.1c-bitrix.ru/api_help/js_lib/kernel/castom_events/bx_addcustomevent.php
- BX.ajax — https://dev.1c-bitrix.ru/api_help/js_lib/ajax/bx_ajax.php
- Веб-антивирус — https://dev.1c-bitrix.ru/user_help/settings/security/security_antivirus.php

**Сообщество:**
- Возврат `EventResult::ERROR` + `ResultError` из событий sale: https://qna.habr.com/q/507618
- Количество в OnSaleOrderBeforeSaved уже зарезервировано: https://qna.habr.com/q/1165900

**Внутренние:** `docs/research/01-site-analysis.md` — конструктор надува, формат `calendar`, правки `delivery.js`.
