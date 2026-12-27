# 01. Анализ фронтенда brav-o.ru: заказ надутых шаров с доставкой

- Дата анализа: 19.12.2026 (суббота), около 19:35–19:45 по Москве (21:35–21:45 по Екатеринбургу).
- Как смотрели: curl с браузерным User-Agent и cookie-jar, gzip-бандлы Bitrix, headless Chrome через CDP (открыть страницу, выбрать 1 набор, перейти к шагу 2, переключить «Доставка по городу», найти адрес магазина). Заказ **не** отправлялся, контактные данные **не** вводились, корзина Bitrix (`sale`) не изменялась.
- Метки: **[проверено]** — видно в живом HTML/JS, в сетевом трафике или в отрисованном DOM; **[предположение]** — вывод из кода или косвенных признаков, без прямой проверки.
- Рабочие файлы (временные, во временной папке сессии): `/private/tmp/claude-501/s/920911305420/scratchpad/site-analysis/` (`dl/` — скачанные HTML/JS/CSS, `render/` — скриншоты и `log.json` с перехваченным AJAX, `scripts/cdp_inflate.mjs` — CDP-скрипт).

---

## 0. Коротко

1. Заказ надутых шаров с доставкой — это **отдельный одностраничный «конструктор надува»**: Bitrix-компонент `webtu:inflate_constructor` на страницах `/inflate/<раздел>/`, интерфейс на **Alpine.js 3.12.0**. Корзину Bitrix и `sale.order.ajax` он **не использует**. Заказ оформляется через `POST /local/components/webtu/inflate_constructor/ajax.php`, после этого — оплата через `/assist/`. **[проверено]**
2. Выбор времени доставки **уже есть** на шаге 2 «Формирование заказа» в блоке `.v26-inflate-checkout__schedule`. При «Доставке по городу» это `<select name="orderTime">` с интервалами `09:00-12:00 / 12:00-15:00 / 15:00-18:00 / 18:00-20:00`, к нему datepicker `orderDate` из jQuery UI: можно выбрать только даты из `calendar.dates` (сейчас 21.12 и 22.12, воскресенье исключено). При самовывозе — `jquery-timepicker` с шагом 30 минут, 09:00–20:00. **[проверено]**
3. Даты и интервалы **приходят с сервера**: сначала JSON внутри HTML (`inflateDeliveryCheckout({...})`), потом поле `calendar` в каждом AJAX-ответе `action=quote`. В JS они не захардкожены. Часы самовывоза захардкожены во inline-скрипте (`Alpine.store('time')`). **[проверено]**
4. Точка интеграции: сервер должен отдавать слоты в `calendar` (расширить формат, например `slots` по датам) и проверять и резервировать слот при оформлении (`ajax.php` конструктора или событие `OnSaleOrderBeforeSaved`). На фронте нужна правка на несколько строк в `delivery.js` и в шаблоне `<select>`.

---

## 1. Путь покупателя

### 1.1. Выбор региона (склада)

- Без выбранного региона `/inflate/` показывает заглушку «Праздник начинается здесь! Выберите регион присутствия магазина…» (`.v26-inflate-stub`) и сразу открывает модалку выбора региона: inline-скрипт делает `$('#js-show-modal-warehouse').click()`. **[проверено]**
- Модалка `#modal-warehouse` (fancybox) содержит radio `name="warehouse"` с классом `js-store-change`. Значения: `1` Свердловская обл. (Екатеринбург), `19` Пермский край / Удмуртия (Пермь), `18` Челябинская / Костанайская обл. (Челябинск), `11` «Другие города, страны», `20` Башкортостан, `23` Тюменская / Курганская / ХМАО. **[проверено]**
- При смене региона уходит AJAX (inline-скрипт в футере):

```js
$('.js-store-change').on('change', function () { changeStore($(this).val()); });
function changeStore(storeId) {
  $.ajax({ method: "POST", url: "/local/components/webtu/store.switcher/ajax.php",
           dataType: "json", data: { storeId: storeId } })
   .done(function (response) { if (response.status == "DONE") location.reload(); });
}
```

  Ответ: `{"status":"DONE"}`. Сервер ставит cookies `STORE_ID=1`, `ORDER_STATE_ID=71` и `ORDER_STORE_ID=1` (path `/personal/cart`), а также `SHOW_INFLATE_BUTTON_ANIMATION`. Сам регион хранится **в сессии** (`PHPSESSID`): если подменить только cookie `STORE_ID`, регион не меняется. **[проверено]**
- Если закрыть модалку крестиком, выбирается первый вариант (`11`, «Другие города»). **[проверено по коду]**
- Для регионов 1, 19 и 18 конструктор одинаковый. Меняются только тексты «Зона доставки — Екатеринбург / Пермь / Челябинск» и адрес самовывоза (пер. Базовый, 52 / ул. Холмогорская, 4г / ул. Каслинская, 5 стр. 1). Календарь сегодня у всех трёх одинаковый, `timezone: "Asia/Yekaterinburg"`. **[проверено]**

### 1.2. `/inflate/` — выбор раздела

Шесть плиток `.v25-inflate-category` **[проверено]**:

| Плитка | URL |
|---|---|
| День рождения | `/inflate/lateksnye_shary_s_geliem/` |
| Девушкам | `/inflate/fontany_iz_sharov_napolnennykh_geliem/` |
| Мужчинам | `/inflate/krugi_i_oformitelskie_folgirovannye_shary_s_geliem/` |
| Влюбленным | `/inflate/figury_i_tsifry_s_geliem/` |
| Праздники | `/inflate/sfery_i_kuby_s_geliem/` |
| Все букеты из шаров | `/inflate/vse_tovary/` |

Вход также через кнопку «Надув шаров» в шапке (`#inflateHeaderButton`, `href="/inflate/"`).

### 1.3. `/inflate/<раздел>/`, шаг 1: выбор наборов (можно несколько)

- Вся страница — форма `<form id="inflate_constructor" x-data="products" action="/local/components/webtu/inflate_constructor/ajax.php">`. **[проверено]**
- Наборы рендерятся из `Alpine.store('goods', {...})`: id, name, price, article, size, img, gallery, video. У каждого набора есть счётчик `−` / `input type=number min=0 max=999` / `+`. Можно выбрать **любое количество разных наборов**. **[проверено]**
- Наборы из разных разделов попадают в одну корзину. Выбор пишется в cookies `inflate_cart` (JSON `formattedCart` по разделам) и `inflate_selected_items_<ID раздела>`. При загрузке любого раздела сервер восстанавливает корзину из `inflate_cart` в объект `cart`, причём цены берёт из каталога, а не из cookie: подставили `price:1`, получили `PRICE:1589`. **[проверено]**
- **Надув отдельно не заказывается.** Каждый товар конструктора уже надутый набор: «Цена указана с учётом стоимости шаров, гелия, ленты и наполнения шаров гелием». Аксессуары добавляются автоматически: «Грузик серебряный конус» (89 ₽, арт. 1250-1) и «Пакет для транспортировки надутых шаров» (35 ₽, арт. 801015). Их количество равно `Σ ceil(кол-во в разделе / multiplicities[раздел])`, кратности такие: `lateksnye…:10, krugi…:5`, остальные `1`. Итоговое количество аксессуаров пересчитывает сервер (`accessories` в ответе). **[проверено]**
- Минимальный заказ — 1 набор («Для оформления заказа нужно выбрать минимум 1 набор»). Сборка заказа стоит 500 ₽ при сумме меньше 10 000 ₽ и бесплатна при большей сумме. **[проверено]**
- При каждом изменении корзины (с задержкой 300 мс) уходит расчёт `action=quote`, см. §2.6. **[проверено]**
- Кнопка «Оформить заказ» на шаге 1 выполняет `step++`: это переход на шаг 2 **на той же странице** (`x-show="step"`), URL не меняется. **[проверено]**

### 1.4. Шаг 2: «Формирование заказа» (оформление и доставка)

Порядок блоков **[проверено, скриншот `render/06-city-with-address.png`]**:

1. «Заказ оплачивается онлайн на сайте».
2. «Выберите способ получения»: radio `orderDelivery` = `pickup` («Самовывоз», по умолчанию) или `city` («Доставка по городу»). Подпись: «Доставка транспортом БРАВО. Зона доставки — Екатеринбург.»
3. Только для `city`: «Адрес доставки в пределах г. Екатеринбурга». Поле `orderAddress` с подсказками и обязательным выбором дома из списка (`orderHouseFiasId`), плюс `orderFlat` и `orderEntrance`.
4. **Блок даты и времени** (`.v26-inflate-checkout__schedule`), подробно в §2.
5. «Введите данные получателя»: `orderLastName`, `orderFirstName`, `orderMiddleName`, `orderPhone` (маска `+7 (999) 999-99-99`), `orderEmail` (для гостя), `orderComment`.
6. Для `city` — текст «Доставка возможна на следующий день после оформления заказа. Для заказов после 20:30 — через день. Стоимость сборки заказа учтена в итоговой сумме.»
7. Кнопка «Оформить заказ» (`checkout()`).

### 1.5. Отправка заказа и оплата **[проверено по коду, сам запрос не выполнялся]**

`checkout()` отправляет `fetch(POST, multipart FormData)` на `/local/components/webtu/inflate_constructor/ajax.php` **без** параметра `action`. Как обрабатывается ответ:

- `result.price && result.is_shipped_successfully == "Y"` → редирект на `/assist/?price=…&inflate=Y&NAME=…&SURNAME=…&EMAIL=…&order_id=…`, то есть на оплату через Assist. Если email не передан: `/assist/?price=…&inflate_id=…&order_id=…`.
- иначе, если есть `result.order_id` → `/personal/orders/detail/<order_id>/`.
- `result.errors` (объект «поле → текст»), `result.missed` (список полей для подсветки), `errors.auth_required` (ссылка `/auth/?backurl=inflate`), `errors.min_qnt` (возврат на шаг 1).
- В ответе также приходят `sessid` (новый токен записывается в скрытое поле), `quote`, `accessories`, `calendar`.

Отсюда **[предположение]**: `ajax.php` сам создаёт заказ Bitrix через API `sale` (`order_id`, страница `/personal/orders/detail/`). Комментарий в `delivery.js`: *«Delivery quotes use the same unsaved Bitrix order calculation as checkout»*.

### 1.6. Обычный магазин (для справки)

- Корзина: `/personal/cart/` (`bitrix:sale.basket.basket`, шаблон `cart`). Пустая корзина: «Способы доставки и оплаты можно выбрать при оформлении заказа». **[проверено]**
- `/order/` при пустой корзине отвечает `302 → /catalog/`. **[проверено]** Оформление обычного (оптового) заказа не смотрели: выбор времени нашёлся в конструкторе надува, а класть товар в корзину правила разрешали, только если иначе выбор времени не увидеть.
- Поток надутых шаров с корзиной `/personal/cart/` **не связан**. **[проверено по коду: товары уходят JSON-ом в `orderItems`, корзина конструктора живёт в cookie]**

---

## 2. Выбор даты и времени доставки

### 2.1. Разметка (шаблон компонента, из HTML страницы) **[проверено]**

```html
<div class="v23-inflate-checkout__group v23-inflate-checkout__group--alt v26-inflate-checkout__schedule">
  <div class="v23-inflate-checkout__heading">
    <div class="v23-inflate-checkout__title"
         x-text="orderDelivery === 'city' ? 'Выберите дату доставки' : 'Выберите дату и время готовности заказа'"></div>
    <div x-show="orderDelivery === 'pickup'" class="v23-inflate-checkout__note">
      Забрать заказ можно в часы работы магазина (<span x-text="$store.time.from.hour…"></span>:… - …)
    </div>
  </div>
  <div class="v23-inflate-date" x-bind:class="{'v26-inflate-date--delivery': orderDelivery === 'city'}">
    <div class="v26-inflate-schedule__field">
      <span class="v23-inflate-input__label" x-text="orderDelivery === 'city' ? 'Дата доставки' : 'Дата готовности'"></span>
      <label class="v23-inflate-date__day v23-inflate-input input-icon padding-left">
        <input x-bind:value="orderDate" type="text" name="orderDate" readonly class="js-v23-inflate-datepicker"
               x-bind:aria-label="orderDelivery === 'city' ? 'Дата доставки' : 'Дата готовности'">
        <svg …/>
        <span x-show="error.orderDate" class="v23-inflate-input__warn">Выберите дату</span>
      </label>
    </div>
    <div class="v26-inflate-schedule__field">
      <span class="v23-inflate-input__label" x-text="orderDelivery === 'city' ? 'Интервал доставки' : 'Время готовности'"></span>
      <!-- самовывоз: jquery-timepicker -->
      <label x-show="orderDelivery === 'pickup'" class="v23-inflate-date__time v23-inflate-input input-icon padding-left">
        <input x-bind:value="orderTime" type="text" name="orderTime"
               x-bind:disabled="orderDelivery !== 'pickup'" aria-label="Время готовности" class="js-v23-inflate-timepicker">
        <svg …/>
        <span x-show="error.orderTime" class="v23-inflate-input__warn">Выберите время</span>
      </label>
      <!-- доставка по городу: интервалы -->
      <label x-show="orderDelivery === 'city'" class="v23-inflate-input v26-inflate-delivery-interval">
        <select x-model="orderTime" x-on:change="validateField('orderTime')" name="orderTime"
                x-bind:disabled="orderDelivery !== 'city'" aria-label="Интервал доставки">
          <template x-for="interval in deliveryCalendar.intervals" :key="interval">
            <option x-bind:value="interval" x-text="interval.replace('-', '–')"></option>
          </template>
        </select>
        <span x-show="error.orderTime" class="v23-inflate-input__warn">Выберите интервал доставки</span>
      </label>
    </div>
  </div>
  <div x-show="orderDelivery === 'city'" class="v26-inflate-delivery-date-note" role="status" aria-live="polite">
    <strong x-text="getDeliverySelectionText()"></strong>   <!-- «Доставка: понедельник, 21 декабря, 09:00–12:00.» -->
  </div>
</div>
```

Как это отрисовалось в headless Chrome при `city` **[проверено]**:

```html
<select name="orderTime" aria-label="Интервал доставки" …>
  <option value="09:00-12:00">09:00–12:00</option>
  <option value="12:00-15:00">12:00–15:00</option>
  <option value="15:00-18:00">15:00–18:00</option>
  <option value="18:00-20:00">18:00–20:00</option>
</select>
<input name="orderDate" readonly class="js-v23-inflate-datepicker hasDatepicker" id="dp1797698486436" aria-label="Дата доставки">
```

### 2.2. Поля **[проверено]**

| Поле | Элемент | Формат | Когда активно |
|---|---|---|---|
| `orderDelivery` | radio | `pickup` \| `city` | всегда |
| `orderDate` | `input.js-v23-inflate-datepicker` (readonly, jQuery UI datepicker) | `dd.mm.yyyy`, например `21.12.2026` | всегда |
| `orderTime` (pickup) | `input.js-v23-inflate-timepicker` (jquery-timepicker) | `HH:MM`, например `09:00` | `disabled`, если не `pickup` |
| `orderTime` (city) | `<select>` | `HH:MM-HH:MM`, например `09:00-12:00` | `disabled`, если не `city` |
| `orderAddress`, `orderHouseFiasId`, `orderFlat`, `orderEntrance` | combobox и input | строка; FIAS-GUID дома | только `city` |

Два контрола с одинаковым `name="orderTime"` переключаются через `disabled`. Значение в FormData `orderFormData()` всё равно выставляет явно из Alpine-состояния.

Стили (CSS компонента `/local/components/webtu/inflate_constructor/templates/.default/style.css`, попадает в page-бандл CSS) **[проверено]**:

```css
.v26-inflate-checkout .v26-inflate-date--delivery { grid-template-columns: minmax(0,1fr) minmax(0,1.2fr); max-width: 350px; }
.v26-inflate-delivery-interval select { background-color:#DCD3E8; border:1px solid #CBC0DB; border-radius:4px; height:50px; padding:0 12px; width:100%; font:inherit; }
.v26-inflate-delivery-date-note { background:#F5ECFA; border-left:3px solid #63438D; color:#4F2A6D; font-size:14px; padding:12px 16px; }
```

### 2.3. Какие значения доступны (19.12.2026, суббота) **[проверено]**

**Доставка по городу (`city`):**
- `calendar.dates = ["21.12.2026","22.12.2026"]`, то есть понедельник и вторник. Воскресенье 20.12 пропущено. Доставки «сегодня» нет.
- `calendar.intervals = ["09:00-12:00","12:00-15:00","15:00-18:00","18:00-20:00"]`. Это **один список для всех дат**, разбивки по дням нет.
- `calendar.interval = "09:00-20:00"` (общее окно), `calendar.timezone = "Asia/Yekaterinburg"`.
- Datepicker: `minDate = dates[0]`, `maxDate = dates[last]`, `beforeShowDay` разрешает только дни из `dates`. Воскресенья получают подсказку «По воскресеньям доставки нет». В отрисованном календаре выбираются только 21 и 22. Отдельной подсказки про субботу нет: есть ли доставка в субботу, по сегодняшним данным не видно, это решает сервер **[предположение]**.
- По умолчанию выбираются `orderDate = dates[0]` и `orderTime = intervals[0]`.

**Самовывоз (`pickup`):**
- Конфиг захардкожен во inline-скрипте страницы:

```js
Alpine.store('time', {
    from:   { hour: 9,  minute: 00 },  // открытие
    to:     { hour: 20, minute: 30 },  // до скольки работает магазин
    orderTo:{ hour: 20, minute: 00 },  // до скольки можно сделать заказ
    minWait: 180,                      // минут на подготовку
});
```

- `minDate` = сейчас + 180 минут. Если это позже 20:00, берётся завтра. Время считается **по часам браузера**, а не по часовому поясу магазина. Datepicker без ограничения сверху.
- Timepicker: `{disableTextInput:true, forceRoundTime:true, listWidth:1, minTime: this.minTime, maxTime:'20:00', timeFormat:'H:i'}`, шаг по умолчанию 30 минут. Список на 20.12: `09:00, 09:30 … 20:00`, всего 23 значения.

### 2.4. Откуда берутся значения **[проверено]**

1. **Сервер вставляет их в HTML** (inline-скрипт шаблона компонента):

```js
Alpine.data('products', () => ({
    ...inflateDeliveryCheckout({"dates":["21.12.2026","22.12.2026"],"interval":"09:00-20:00",
        "intervals":["09:00-12:00","12:00-15:00","15:00-18:00","18:00-20:00"],"timezone":"Asia\/Yekaterinburg"}),
    get quoteKey() { return this.getQuoteKey(); },
    get summary() { return this.getSummary(); },
    get assemblyText() { return this.getAssemblyText(); },
    step: 0, …
```

2. **Обновляются по AJAX.** Каждый ответ `ajax.php` (как `action=quote`, так и оформление) может содержать `calendar`, и тогда вызывается `updateDeliveryCalendar(result.calendar)` → `setCityCalendar()`. Расчёт `quote` перезапускается при изменении корзины, способа получения или дома, при переходе на шаг 2, на `window focus` и на `pageshow`. Значит, свежий календарь уже регулярно приходит на клиент.

Отдельного эндпоинта «получить слоты» нет. Календарь — часть ответа расчёта заказа. **[проверено]**

### 2.5. JS-код, который этим управляет **[проверено]**

- `/local/components/webtu/inflate_constructor/templates/.default/delivery.js?v=1796896437` (файл от 10.12.2026, **не входит в бандл**, подключается отдельным `<script>`). Определяет `window.inflateDeliveryCheckout(calendar)` и возвращает mixin для Alpine:
  - `setCityCalendar()` — настраивает jQuery UI datepicker (`minDate`, `maxDate`, `beforeShowDay`) и подбирает `orderDate` и `orderTime` под календарь;
  - `updateDeliveryCalendar(value)` — принимает `calendar` с сервера;
  - `changeDeliveryMode()` — переключает pickup и city, запоминает выбор для каждого режима, удаляет или создаёт timepicker;
  - `initPickupTimepicker()`, `getDeliverySelectionText()`, `orderFormData()`, `scheduleQuote()`, `refreshQuote()`, `searchAddress()`, `selectAddress()`, `initDeliveryCheckout(minDate)` (здесь `$watch` на `quoteKey`, `orderDelivery`, `step`).
- Inline-скрипт шаблона (`Alpine.data('products')`): `init()` (создание datepicker и timepicker, маска телефона, вызов `this.initDeliveryCheckout(minDate)`), геттер `minTime`, `validateFields()`, `checkout()`.
- `/local/templates/.default/js/vendor/alpinejs.min.js` (Alpine **3.12.0**, `defer`, вне бандла).
- jQuery UI datepicker с локализацией `datepicker-ru.js` и `jquery.timepicker.min.js` входят в общий template-бандл.

Важная деталь Alpine для доработки: mixin подмешивается через `...spread`, а spread **вычисляет геттеры один раз**. Поэтому реактивные геттеры объявлены прямо в `products()` (`get quoteKey() { return this.getQuoteKey(); }`). Новые реактивные вычисления нужно делать методами (`getX()`) или геттерами в inline-части. **[проверено по коду]**

### 2.6. AJAX `action=quote`: запрос и ответ **[проверено, перехвачено в Chrome]**

`POST /local/components/webtu/inflate_constructor/ajax.php`, `Content-Type: multipart/form-data` (обычный `fetch` с `FormData`, без `X-Requested-With`).

Запрос («Доставка по городу», дом выбран):

```
sessid=dc261a425a5ccd6e6aa00457feb8135c
checkoutVersion=2
weightCount=1
packetCount=1
orderDelivery=city
orderAddress=г Екатеринбург, Базовый пер, д 52
orderDate=21.12.2026
orderTime=09:00-12:00
orderLastName= orderFirstName= orderMiddleName= orderPhone= orderEmail= orderComment=   (пустые)
orderItems=[{"id":"69856","count":1}]
orderHouseFiasId=00f5699d-67f1-452d-9128-9e7d0968b407
quotedTotal=            (при повторном расчёте — прошлая сумма)
action=quote
```

Ответ:

```json
{"quote":{"assemblyPrice":500,"productsDiscount":0,"total":2213,"currency":"RUB"},
 "calendar":{"dates":["21.12.2026","22.12.2026"],"interval":"09:00-20:00",
             "intervals":["09:00-12:00","12:00-15:00","15:00-18:00","18:00-20:00"],
             "timezone":"Asia\/Yekaterinburg"},
 "accessories":{"weightCount":1,"packetCount":1}}
```

(Тот же набор при самовывозе: `total 1713`, `assemblyPrice 0`. Сумма 1589 + 89 + 35. При доставке добавляется сборка 500 ₽.)

`action=addressSuggestions` (подсказки адреса, ищет только в зоне доставки региона):

```
sessid=…  checkoutVersion=2  action=addressSuggestions  query=пер Базовый 52  includeStreets=Y
→ {"suggestions":[{"houseFiasId":"00f5699d-67f1-452d-9128-9e7d0968b407","address":"г Екатеринбург, Базовый пер, д 52"}]}
```

Если выбрана улица без дома, приходит `streetFiasId`. Коды ошибок `errorCodes.orderAddress`: `ADDRESS_SERVICE_UNAVAILABLE`, `ADDRESS_OUT_OF_ZONE`, `DELIVERY_UNAVAILABLE`, `INVALID_ADDRESS`. **[проверено по коду delivery.js]**

### 2.7. Как выбранное значение уходит при оформлении

- Тот же `ajax.php`, **без `action`**, все поля формы плюс `orderItems`, `orderDelivery`, `orderDate`, `orderTime`, `orderHouseFiasId`, `orderAddress`, `quotedTotal`. Это не `sale.order.ajax` и не `/bitrix/services/main/ajax.php`. **[проверено по коду]**
- В какие свойства заказа Bitrix (ID или CODE) сервер пишет `orderDate`/`orderTime` (свойство заказа, комментарий или поле отгрузки), с клиента не видно. Нужен доступ к `ajax.php` или к админке «Магазин → Настройки → Свойства заказа». **[не проверено]**
- Сервер почти наверняка проверяет дату и интервал по своему календарю: календарь возвращается и в ответе на оформление, а при ошибке поля приходят `missed`/`errors`. **[предположение]**

### 2.8. Замечания по текущей логике

- Доставка только со следующего дня, интервалы по 3 часа, воскресенье выходное. В подсказке написано «после 20:30 — через день», а `orderTo` для самовывоза 20:00. **[проверено]**
- Сервер Bitrix работает по Москве (`SERVER_TZ_OFFSET: 10800`, cookie `BRAVO_CK_LAST_VISIT` в московском времени), а календарь считается по `Asia/Yekaterinburg` (UTC+5). Это важно для слотов «на сегодня». **[проверено]**
- `minTime` и `minDate` самовывоза считаются по часам **браузера**: у клиента в другом часовом поясе ограничения будут сдвинуты. **[проверено по коду]**
- Функциональность новая: `delivery.js` и `style.css` компонента от 10.12.2026, классы `v26-*`. Сайт активно дорабатывает подрядчик webtu. **[проверено по mtime в URL; кто подрядчик — предположение по пространству имён `webtu`]**

---

## 3. Фронтенд-стек

### 3.1. Библиотеки (версии из заголовков файлов и runtime в Chrome) **[проверено]**

| Библиотека | Версия | Источник |
|---|---|---|
| jQuery | **3.2.1** | `/local/templates/.default/js/vendor/jquery.min.js`; runtime `jQuery.fn.jquery` |
| jQuery UI (в т.ч. datepicker) | **1.12.1** (сборка 2016-09-14), локаль `datepicker-ru.js` | `jquery-ui-latest.min.js`; runtime `jQuery.ui.version` |
| fancyBox | **3.5.7** | `jquery.fancybox.min.js` |
| jquery-timepicker (jonthornton) | ES-сборка 1.14.x (`listWidth`, `wrapHours`, `anytime2int`); точная версия в файле не указана **[предположение по признакам]** | `jquery.timepicker.min.js` (от 18.04.2023) |
| jQuery Masked Input | **1.4.1** | `jquery.maskedinput.min.js` |
| Alpine.js | **3.12.0** (только на страницах `/inflate/<раздел>/`) | `/local/templates/.default/js/vendor/alpinejs.min.js`; runtime `Alpine.version` |
| slick | 1.6.0 | `slick.min.js` |
| Select2 | 4.1.0-rc.0 (+ `select2-ru.js`) | `select2.min.js` |
| tooltipster | 4.2.6 (+ follower) | |
| toastr | 2.1.4 | |
| jQuery Lazy | 1.7.10 | |
| jquery-mousewheel | 3.1.13 | |
| malihu mCustomScrollbar | 3.1.5 | |
| EasyAutocomplete | 1.3.5 (подключён дважды: обычный и min) | |
| zoomIt | — | |
| Vue / React | **нет** (поиск по бандлам и HTML ничего не дал) | |

Сторонние скрипты: Яндекс.Метрика `23164714`, Google Analytics `UA-64488352-1` (gtag), VK Retargeting, JivoSite (`/jivosite/jivosite.js` и виджет), Google reCAPTCHA v2 (`recaptchaFree`) в формах обратной связи. **[проверено]**

### 3.2. Ядро Bitrix (BX) **[проверено]**

- Подключено: `core.min.js` (с `core_ajax`, `core_promise`, `loadext`, `lazyload`, `parambag`, полифилы), `baseline.bundle.min.js`, `pull.client.min.js`, `rest.client.min.js` (при этом `pull_server_enabled: "N"`).
- `BX.message({... "SITE_ID":"s1", "COOKIE_PREFIX":"BRAVO_CK", "SERVER_TZ_OFFSET":"10800", "bitrix_sessid":"…"})`.
- Где используется: `BX.ajax({...})` в `main.js` (избранное, количество в корзине, суммы заказов), `BX.ajax.submitComponentForm` (формы обратной связи и «быстрый заказ по артикулу»), `BitrixSmallCart` (мини-корзина `sale.basket.basket.line`), `BX.addCustomEvent('OnBasketChange')`, композитные фреймы (`<!--'start_frame_cache_bx_basketFKauiI'-->`).
- Конструктор надува работает на Alpine, jQuery и нативном `fetch`. BX там нужен только для отрисовки `sessid` на сервере.

### 3.3. Сборка и подключение **[проверено]**

- Шаблон сайта `bravo` (`/bitrix/cache/js/s1/bravo/...`), исходники лежат в `/local/templates/.default/` (js, css, fonts, img, components).
- Оптимизация ассетов Bitrix: `template_<hash>_v1.js?<mtime><size>` (≈807 КБ, отдаётся сжатым gzip — через curl нужен `--compressed`/`gunzip`) и `page_<hash>_v1.js` (для `/inflate/` это `script.js` компонента со slick-слайдером видео). Точно так же собраны CSS: `template_<hash>_v1.css` (≈563 КБ) и `page_<hash>_v1.css` (стиль компонента). Состав бандлов виден в `BX.setJSList([...])`/`BX.setCSSList([...])` и в комментариях `/* Start:"a:4:{...}"*/`.
- Вне бандла: `delivery.js?v=<mtime>` и `alpinejs.min.js` (`defer`). Inline-скрипт с `document.addEventListener('alpine:init', …)` регистрирует `Alpine.store('goods')`, `Alpine.store('time')`, `Alpine.data('inflateGallery')`, `Alpine.data('products')`.

Актуальные URL бандлов на 19.12.2026:

```
/bitrix/cache/js/s1/bravo/template_7580f318e2073644b442aa02e2a2a78b/template_7580f318e2073644b442aa02e2a2a78b_v1.js?1796119872807648
/bitrix/cache/js/s1/bravo/page_91586e420c32b5070b58647f8f909061/page_91586e420c32b5070b58647f8f909061_v1.js?17945522171100
/bitrix/cache/css/s1/bravo/template_cd96eab395cdaeeba435f84dc4d158de/template_cd96eab395cdaeeba435f84dc4d158de_v1.css?1795675828563545
/bitrix/cache/css/s1/bravo/page_0512aa6aee32328adba363c6aee440b7/page_0512aa6aee32328adba363c6aee440b7_v1.css?17968964728078
```

### 3.4. Шрифты и цвета **[проверено]**

- Свои шрифты (`@font-face` inline в `<head>`, woff/ttf/svg из `/local/templates/.default/fonts/`): **MuseoSansCyrl-500 / -700 / -900**, **MuseoCyrl-500 / -700**. Иконки: `fontello`, `fontello-tg`, `fontello-whatsapp`. В одном месте `Saira Condensed`.
- Палитра (CSS-переменные): `--color-purple-600:#4F2A6D` (основной тёмный), `--color-purple-500:#63438D`, `--color-purple-400:#7350A5`, `--color-purple-200:#DCD4E2`, `--color-purple-100:#F2F0F7`, `--color-pink:#E01F72`.

---

## 4. AJAX-эндпоинты и CSRF

| Эндпоинт | Метод и параметры | Назначение | CSRF |
|---|---|---|---|
| `/local/components/webtu/inflate_constructor/ajax.php` | POST multipart; `action=quote` / `addressSuggestions` / без action (оформление); `checkoutVersion=2` | расчёт, подсказки адреса, **создание заказа надува** | `sessid` (обновляется из ответа) **[проверено]** |
| `/local/components/webtu/store.switcher/ajax.php` | POST `storeId` | смена региона/склада → `{"status":"DONE"}` | нет **[проверено]** |
| `/local/templates/.default/components/bitrix/sale.basket.basket/cart/ajax.php` | POST `action=addToCart(item_id,quantity)` / `massAddToCart(item_ids)` / `addToFavourite(item_id)` | обычная корзина | нет **[проверено по коду]** |
| `/local/templates/.default/components/bitrix/sale.basket.basket/bravo/ajax.php` | POST `action=getQuantity` / `getFavouriteQuantity` / `toDelay(productId, basketItemId, quantity, inflate='нет')` / `deleteFromDelay` | избранное и количество | нет **[проверено по коду]** |
| `/local/php_interface/ajax/customAddToCart.php` | POST `IDS[<id>]=<qty>` | массовое добавление в корзину | нет |
| `/local/components/bitrix/sale.basket.basket.line/ajax.php` | BitrixSmallCart | мини-корзина | `sessid` (стандартно) **[предположение]** |
| `/local/php_interface/ajax/addressSuggest.php` | GET-фраза (EasyAutocomplete) | старые подсказки адреса `.js-delivery-address` | нет |
| `/local/php_interface/ajax/checkOrdersSum.php` | POST `action=getOrderSum` | суммы заказов в ЛК | нет |
| `/local/php_interface/ajax/searchSuggest.php`, `/local/templates/.default/ajax/getQuantSect.php`, `/local/templates/.default/ajax/sortableTag.php` | | поиск и каталог | нет |
| `/local/components/webtu/subscribe/ajax.php` | POST `email` | подписка | — |
| `/bitrix/tools/conversion/ajax_counter.php` | POST `SITE_ID, sessid, HTTP_REFERER` | счётчик конверсии | `sessid` |

- `/bitrix/services/main/ajax.php` (`BX.ajax.runAction`/`runComponentAction`) и `/ajax/...` **не используются**. **[проверено поиском по бандлу и HTML]**
- CSRF: стандартный Bitrix `bitrix_sessid` (`BX.bitrix_sessid()`, скрытое поле `<input type="hidden" name="sessid" id="sessid" value="…">` из `bitrix_sessid_post()`). Конструктор после каждого оформления получает новый `result.sessid`. Сессия в cookie `PHPSESSID`, гость в `BRAVO_CK_GUEST_ID`.
- Перед сайтом стоит ddos-guard (cookies `__ddg1_`, `__ddg8_`, `__ddg9_`, `__ddg10_`). curl с браузерным UA и cookie-jar проходит, headless Chrome тоже. **[проверено]**

---

## 5. Рекомендации по интеграции слотов

### 5.1. Чем наши правила отличаются от текущих

| | Сейчас на сайте | Наш сервис |
|---|---|---|
| Сегодня | доставки нет (только со следующего дня) | свободные часовые слоты 10–17, открытые менеджером |
| Завтра и послезавтра | 4 интервала по 3 часа (09–20) | только 10:00–11:00 |
| Выходные | нет доставки в воскресенье (про субботу не видно) | нет доставки в субботу и воскресенье |
| Модель данных | `intervals` общий для всех дат | слоты **по датам** |
| Занятость | нет | слот пропадает, когда занят |

Значит, придётся менять и сервер (как строится `calendar`, валидация), и шаблон (интервалы для каждой даты).

### 5.2. Рекомендуемый вариант: сервер отдаёт слоты в существующем `calendar`

**Формат.** Добавить к `calendar` карту слотов, остальные поля оставить для обратной совместимости:

```json
"calendar": {
  "dates": ["19.12.2026", "22.12.2026", "23.12.2026"],
  "intervals": ["10:00-11:00"],
  "slots": {
    "19.12.2026": ["12:00-13:00", "15:00-16:00"],
    "22.12.2026": ["10:00-11:00"],
    "23.12.2026": ["10:00-11:00"]
  },
  "timezone": "Asia/Yekaterinburg"
}
```

Даты без свободных слотов (а также субботы и воскресенья) просто не попадают в `dates`. Datepicker уже скрывает всё, чего нет в `dates`.

**Фронтенд** (`delivery.js` и `template.php` компонента), около 10 строк:

```js
// delivery.js: метод, НЕ геттер (из-за ...spread)
getCityIntervals() {
    const c = this.deliveryCalendar || {};
    return (c.slots && c.slots[this.orderDate]) || c.intervals || [];
},
// в setCityCalendar(): вместо this.deliveryCalendar.intervals
if (!this.getCityIntervals().includes(this.orderTime)) this.orderTime = this.getCityIntervals()[0] || null;
// в initDeliveryCheckout(): сбрасывать слот при смене даты
this.$watch('orderDate', () => {
    if (this.orderDelivery === 'city' && !this.getCityIntervals().includes(this.orderTime)) {
        this.orderTime = this.getCityIntervals()[0] || null;
    }
});
```

```html
<!-- template.php: select интервалов -->
<template x-for="interval in getCityIntervals()" :key="interval"> … </template>
```

Плюс заменить тексты: «Доставка возможна на следующий день…» → «Сегодня — по свободным слотам, завтра и послезавтра — 10:00–11:00. Сб, Вс — без доставки». В `beforeShowDay` добавить подсказку для субботы. Ещё можно заменить `<select>` на кнопки-слоты внутри `.v26-inflate-delivery-interval`, оставив тот же `name="orderTime"` и `x-model="orderTime"`.

Занятость слотов обновлять отдельно не нужно: `calendar` уже приходит при каждом `refreshQuote()` (смена корзины или адреса, переход на шаг 2, `focus`, `pageshow`). Если надо чаще, можно добавить периодический `refreshQuote()` на шаге 2.

**Сервер (Bitrix):**
1. Там, где сейчас строится `calendar` (класс или `component.php` компонента `webtu:inflate_constructor` и ветка `quote` в `ajax.php`), запрашивать у нашего сервиса свободные слоты для региона или склада (`STORE_ID` из сессии: 1, 19 или 18) и собирать `dates`/`slots`. Короткий кеш 15–30 секунд, при недоступности сервиса — безопасное поведение (например, «только самовывоз» или старые интервалы). **[рекомендация]**
2. **Проверка и резервирование при оформлении.** В ветке оформления `ajax.php`, до сохранения заказа: проверить, что пара `orderDate`+`orderTime` свободна в сервисе, и атомарно поставить hold с TTL. При отказе вернуть в существующем формате `{"errors":{"orderTime":"Слот уже занят, выберите другой"},"missed":["orderTime"],"calendar":{…свежий…}}`: фронт сам покажет ошибку, подсветит поле и обновит календарь, менять JS не придётся.
3. Если правка `ajax.php` нежелательна, есть универсальный перехват — обработчики событий модуля `sale` в `/local/php_interface/init.php`: `OnSaleOrderBeforeSaved` (вернуть `EventResult::ERROR` с `ResultError`, если слот занят, для заказов надува с доставкой), `OnSaleOrderSaved` (подтвердить бронь с `order_id`, `IS_NEW = true`), `OnSaleOrderCanceled` / `OnSaleStatusOrderChange` / неоплата (освободить слот). Это стандартный API Bitrix D7, на сайте не проверялось. **[предположение]** Коды свойств заказа, в которые конструктор пишет дату и интервал, надо посмотреть в `ajax.php` или в админке.
4. Оплата идёт **после** создания заказа (редирект на `/assist/`). Поэтому слот нужно держать с TTL до оплаты и освобождать, если заказ не оплачен или отменён.
5. Время считать в `Asia/Yekaterinburg`, а не по серверному Москве и не по браузеру. Правило «сегодня» должно учитывать текущий час и время на сборку.

### 5.3. Запасной вариант: только клиентская надстройка (без правок сервера — не рекомендуется)

Отдельный скрипт после `alpine:init` достаёт компонент `Alpine.$data(document.getElementById('inflate_constructor'))`, перехватывает `updateDeliveryCalendar` и подменяет `deliveryCalendar` данными нашего сервиса. Точка в DOM: `.v26-inflate-checkout__schedule .v26-inflate-delivery-interval`. Минусы: серверная проверка `ajax.php`, скорее всего, отклонит даты и интервалы не из своего календаря **[предположение]**. Слот не резервируется атомарно. Любой ответ `quote` перетрёт подмену. Для демо годится, для продакшена нет.

### 5.4. Что понадобится от владельца сайта

- Доступ к коду `/local/components/webtu/inflate_constructor/` (`class.php`/`component.php`, `ajax.php`, `templates/.default/template.php`, `delivery.js`) и к `/local/php_interface/init.php`.
- Коды свойств заказа «дата/интервал доставки» и признак «заказ надува» (тип плательщика, служба доставки или свойство).
- Правила по регионам: слоты общие или отдельные для Екатеринбурга, Перми и Челябинска (`STORE_ID` 1/19/18; часовой пояс сейчас у всех `Asia/Yekaterinburg`).

---

## 6. Ограничения и что сделано на сайте

- **Не проверено:** реальное оформление (запрещено правилами), коды свойств заказа, есть ли серверная валидация `orderTime`, поведение в субботу (сегодня суббота, в `dates` её нет, потому что доставка только со следующего дня), обычное оформление `/order/` для каталожной корзины.
- **Запросы к сайту:** около 20 запросов страниц, бандлов и ассетов через curl с паузами около 1 секунды. `store.switcher` 4 раза (регионы 1→19→18→1, меняется только сессия). Одна сессия headless Chrome: 5 POST на `ajax.php` конструктора (4 × `action=quote` — несохраняемый расчёт, 1 × `addressSuggestions` по публичному адресу магазина). В обычную корзину ничего не добавлялось, контактные данные не отправлялись, заказ не создавался.
- **Скриншоты** (временная папка): `/private/tmp/claude-501/s/920911305420/scratchpad/site-analysis/render/02-step2-pickup.png`, `/private/tmp/claude-501/s/920911305420/scratchpad/site-analysis/render/04-step2-city.png`, `/private/tmp/claude-501/s/920911305420/scratchpad/site-analysis/render/05-city-datepicker-open.png`, `/private/tmp/claude-501/s/920911305420/scratchpad/site-analysis/render/06-city-with-address.png`. Полный перехват AJAX: `/private/tmp/claude-501/s/920911305420/scratchpad/site-analysis/render/log.json`.
