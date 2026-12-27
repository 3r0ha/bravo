/**
 * Bravo Slots — виджет выбора слота доставки в оформлении заказа 1С-Битрикс (bitrix:sale.order.ajax).
 *
 * Подключается на странице оформления PHP-обработчиком OnSaleComponentOrderJsData
 * (\Bravo\Slots\Handlers::injectAssets()), который перед этим выводит window.BRAVO_SLOTS_CONFIG:
 *   {
 *     apiBase:     "https://slots.example.ru",            // публичный адрес API (GET /api/v1/slots)
 *     widgetSrc:   "https://slots.example.ru/widget/bravo-slots.js",
 *     properties:  { "1": {DATE: 21, HOUR: 22, LABEL: 23} },  // PERSON_TYPE_ID → ID свойств заказа
 *     deliveryIds: [2, 3],                                // службы доставки со слотами; [] — любые
 *     required:    true,
 *     mountAfter:  "#bx-soa-delivery",                   // после какого блока вставить виджет
 *     title:       "Время доставки",
 *     messages:    {required: "...", taken: "..."}
 *   }
 *
 * Как переживаем перерисовки sale.order.ajax:
 *  1. Виджет живёт в своём контейнере #bravo-slots-root ВНЕ блоков, которые компонент перерисовывает
 *     (вставляется после #bx-soa-delivery). Если контейнер всё-таки удалили (старый шаблон с заменой
 *     HTML формы) — создаём заново и перемонтируем виджет.
 *  2. Выбор хранится в JS (state) и при каждой синхронизации пишется в скрытые поля формы
 *     ORDER_PROP_<ID> (ID зависит от типа плательщика). Свойства «Служебные» (UTIL=Y) шаблон не рисует,
 *     поэтому поля создаём сами; если свойства не служебные и шаблон нарисовал свои поля — пишем в них
 *     и прячем их строки [data-property-id-row].
 *  3. Синхронизация запускается: на DOMContentLoaded; на BX-событие 'onAjaxSuccess' (после каждого
 *     AJAX-ответа компонента); на 'BX.Sale.OrderAjaxComponent:onBeforeSendRequest' (непосредственно перед
 *     сериализацией формы — тут же проверяем, что слот выбран, и при необходимости отменяем отправку);
 *     и из MutationObserver (запасной вариант для нестандартных шаблонов).
 *
 * ES5 без сборки. Нужен jQuery (на сайте уже есть) — для jQuery-плагина виджета.
 */
(function (window, document) {
    'use strict';

    if (window.BravoSlotsCheckout) {
        return; // уже подключён
    }

    var ROOT_ID = 'bravo-slots-root';
    var INPUT_IDS = {date: 'bravo-slots-date', hour: 'bravo-slots-hour', label: 'bravo-slots-label'};
    var PROP_ATTR = 'data-bravo-slots-prop';
    var MARKER_NAME = 'BRAVO_SLOTS_UI';
    var BEFORE_SEND_EVENT = 'BX.Sale.OrderAjaxComponent:onBeforeSendRequest';

    var cfg = null;
    var state = {date: '', hour: '', label: ''};
    var widgetCallbacks = [];
    var widgetLoading = false;
    var syncTimer = null;
    var observer = null;
    var jqBound = false;

    /* ---------------- helpers ---------------- */

    function debug() {
        if (cfg && cfg.debug && window.console) {
            window.console.log.apply(window.console, ['[bravo-slots]'].concat([].slice.call(arguments)));
        }
    }

    function getForm() {
        return document.getElementById('bx-soa-order-form') || document.querySelector('form[name="ORDER_FORM"]');
    }

    function getComponent() {
        var c = window.BX && window.BX.Sale && window.BX.Sale.OrderAjaxComponent;
        return c && c.result ? c : null;
    }

    function inDocument(node) {
        return !!(node && document.body && document.body.contains(node));
    }

    function removeNode(node) {
        if (node && node.parentNode) {
            node.parentNode.removeChild(node);
        }
    }

    function selectedValue(form, name) {
        var el = form.querySelector('input[name="' + name + '"]:checked') ||
            form.querySelector('select[name="' + name + '"]') ||
            form.querySelector('input[type="hidden"][name="' + name + '"]');
        return el ? String(el.value) : '';
    }

    function currentPersonTypeId(form) {
        var c = getComponent(), pt;
        if (c && typeof c.getSelectedPersonType === 'function') {
            try {
                pt = c.getSelectedPersonType();
                if (pt && pt.ID) {
                    return String(pt.ID);
                }
            } catch (e) { /* шаблон без этих блоков — смотрим в форму */ }
        }
        return selectedValue(form, 'PERSON_TYPE');
    }

    function currentDeliveryId(form) {
        var c = getComponent(), d;
        if (c && typeof c.getSelectedDelivery === 'function') {
            try {
                d = c.getSelectedDelivery();
                if (d && d.ID) {
                    return String(d.ID);
                }
            } catch (e) { /* см. выше */ }
        }
        return selectedValue(form, 'DELIVERY_ID');
    }

    function propertyIds(form) {
        var map = cfg.properties || {}, pt = currentPersonTypeId(form), keys = Object.keys(map);
        if (pt && map[pt]) {
            return map[pt];
        }
        return keys.length === 1 ? map[keys[0]] : null;
    }

    function isApplicable(form) {
        var ids = cfg.deliveryIds || [], d, i;
        if (!propertyIds(form)) {
            return false;
        }
        if (!ids.length) {
            return true;
        }
        d = parseInt(currentDeliveryId(form), 10);
        for (i = 0; i < ids.length; i++) {
            if (parseInt(ids[i], 10) === d) {
                return true;
            }
        }
        return false;
    }

    function hasSlot() {
        return state.date !== '' && state.hour !== '';
    }

    /* ---------------- контейнер и виджет ---------------- */

    function findAnchor() {
        var list = String(cfg.mountAfter || '').split(','), i, el;
        for (i = 0; i < list.length; i++) {
            if (list[i].replace(/\s+/g, '') === '') {
                continue;
            }
            try {
                el = document.querySelector(list[i]);
            } catch (e) {
                el = null;
            }
            if (el) {
                return el;
            }
        }
        return null;
    }

    function ensureRoot(form) {
        var root = document.getElementById(ROOT_ID), anchor, input, key;
        if (inDocument(root)) {
            return root;
        }
        removeNode(root);

        root = document.createElement('div');
        root.id = ROOT_ID;
        root.className = 'bravo-slots';
        root.innerHTML = '<div class="bravo-slots__title"></div>' +
            '<div class="bravo-slots__error" role="alert" style="display:none;color:#d0021b;margin:8px 0"></div>' +
            '<div class="bravo-slots__widget"></div>';
        root.querySelector('.bravo-slots__title').textContent = cfg.title || 'Время доставки';

        // Поля, в которые пишет сам виджет. Без name и disabled — в запрос компонента не попадают.
        for (key in INPUT_IDS) {
            if (INPUT_IDS.hasOwnProperty(key)) {
                input = document.createElement('input');
                input.type = 'hidden';
                input.id = INPUT_IDS[key];
                input.disabled = true;
                input.value = state[key];
                root.appendChild(input);
            }
        }

        anchor = findAnchor();
        if (anchor && anchor.parentNode) {
            anchor.parentNode.insertBefore(root, anchor.nextSibling);
        } else {
            form.appendChild(root);
        }
        debug('root created');
        return root;
    }

    function waitFor(test, timeoutMs, done) {
        var started = Date.now();
        (function tick() {
            if (test()) {
                done(true);
            } else if (Date.now() - started > timeoutMs) {
                done(false);
            } else {
                setTimeout(tick, 50);
            }
        })();
    }

    function flushWidgetCallbacks() {
        var $ = window.jQuery, list = widgetCallbacks, i;
        widgetCallbacks = [];
        widgetLoading = false;
        if (!$ || !$.fn || !$.fn.bravoSlots) {
            showError('Не удалось загрузить выбор времени доставки. Обновите страницу.');
            return;
        }
        for (i = 0; i < list.length; i++) {
            list[i]($);
        }
    }

    /** Вызывает cb(jQuery), когда jQuery и плагин $.fn.bravoSlots готовы (скрипт виджета грузим один раз). */
    function withWidget(cb) {
        var $ = window.jQuery;
        if ($ && $.fn && $.fn.bravoSlots) {
            cb($);
            return;
        }
        widgetCallbacks.push(cb);
        if (widgetLoading) {
            return;
        }
        widgetLoading = true;
        waitFor(function () { return !!window.jQuery; }, 10000, function (ok) {
            var script;
            if (!ok) {
                widgetLoading = false;
                debug('jQuery not found');
                return;
            }
            bindJQuery();
            if (window.jQuery.fn.bravoSlots) {
                flushWidgetCallbacks();
                return;
            }
            script = document.createElement('script');
            script.src = cfg.widgetSrc;
            script.async = true;
            script.onload = flushWidgetCallbacks;
            script.onerror = function () {
                widgetLoading = false;
                widgetCallbacks = [];
                showError('Не удалось загрузить выбор времени доставки. Обновите страницу.');
            };
            (document.head || document.body).appendChild(script);
        });
    }

    function mountWidget(root) {
        var holder = root.querySelector('.bravo-slots__widget');
        if (!holder || holder.getAttribute('data-mounted') === 'Y') {
            return;
        }
        holder.setAttribute('data-mounted', 'Y');
        withWidget(function ($) {
            if (!inDocument(holder)) {
                return;
            }
            try {
                $(holder).bravoSlots({
                    apiBase: cfg.apiBase,
                    dateInput: '#' + INPUT_IDS.date,
                    hourInput: '#' + INPUT_IDS.hour,
                    labelInput: '#' + INPUT_IDS.label
                });
                debug('widget mounted');
            } catch (e) {
                holder.removeAttribute('data-mounted');
                showError('Не удалось загрузить выбор времени доставки. Обновите страницу.');
            }
        });
    }

    /** Пересоздать виджет (например, после 409 — чтобы он заново запросил свободные слоты). */
    function remountWidget() {
        var root = document.getElementById(ROOT_ID), holder, fresh;
        if (!root) {
            return;
        }
        holder = root.querySelector('.bravo-slots__widget');
        fresh = document.createElement('div');
        fresh.className = 'bravo-slots__widget';
        if (holder) {
            if (window.jQuery) {
                try {
                    window.jQuery(holder).off().removeData();
                } catch (e) { /* ignore */ }
            }
            holder.parentNode.replaceChild(fresh, holder);
        } else {
            root.appendChild(fresh);
        }
        mountWidget(root);
    }

    function showError(text) {
        var root = document.getElementById(ROOT_ID), box = root && root.querySelector('.bravo-slots__error');
        if (!box) {
            return;
        }
        box.textContent = text;
        box.style.display = '';
        if (typeof root.scrollIntoView === 'function') {
            root.scrollIntoView({behavior: 'smooth', block: 'center'});
        }
    }

    function hideError() {
        var box = document.querySelector('#' + ROOT_ID + ' .bravo-slots__error');
        if (box) {
            box.textContent = '';
            box.style.display = 'none';
        }
    }

    /* ---------------- запись в свойства заказа ---------------- */

    function hideRow(el) {
        var row = el.closest ? el.closest('[data-property-id-row]') : null;
        if (row && row.style.display !== 'none') {
            row.style.display = 'none';
        }
    }

    /**
     * Пишет value во все поля ORDER_PROP_<id> формы.
     * Есть поля, нарисованные шаблоном (свойство не служебное) → пишем в них и прячем строку.
     * Нет → создаём своё скрытое поле (если create) или удаляем своё.
     */
    function writeProp(form, id, value, create) {
        var name, nodes, own = null, foreign = 0, i, el;
        if (!id) {
            return;
        }
        name = 'ORDER_PROP_' + id;
        nodes = form.querySelectorAll('[name="' + name + '"]');
        for (i = 0; i < nodes.length; i++) {
            el = nodes[i];
            if (el.hasAttribute(PROP_ATTR)) {
                own = el;
                continue;
            }
            foreign++;
            if (el.value !== value) {
                el.value = value;
            }
            hideRow(el);
        }
        if (foreign || !create) {
            removeNode(own);
            return;
        }
        if (!own) {
            own = document.createElement('input');
            own.type = 'hidden';
            own.name = name;
            own.setAttribute(PROP_ATTR, String(id));
            form.appendChild(own);
        }
        own.value = value;
    }

    function setMarker(form, on) {
        var marker = form.querySelector('input[name="' + MARKER_NAME + '"]');
        if (!on) {
            removeNode(marker);
            return;
        }
        if (!marker) {
            marker = document.createElement('input');
            marker.type = 'hidden';
            marker.name = MARKER_NAME;
            marker.value = 'Y';
            form.appendChild(marker);
        }
    }

    function sync() {
        var form = getForm(), root, applicable, ids, keep = {}, ours, i;
        if (!form || !cfg) {
            return;
        }
        applicable = isApplicable(form);
        ids = propertyIds(form);
        root = ensureRoot(form);
        root.style.display = applicable ? '' : 'none';
        if (applicable) {
            mountWidget(root);
        }
        setMarker(form, applicable);

        // Удаляем свои поля, не относящиеся к текущему типу плательщика.
        if (ids) {
            keep[String(ids.DATE)] = keep[String(ids.HOUR)] = keep[String(ids.LABEL)] = true;
        }
        ours = form.querySelectorAll('input[' + PROP_ATTR + ']');
        for (i = 0; i < ours.length; i++) {
            if (!applicable || !keep[ours[i].getAttribute(PROP_ATTR)]) {
                removeNode(ours[i]);
            }
        }
        if (!ids) {
            return;
        }
        writeProp(form, ids.DATE, applicable ? state.date : '', applicable);
        writeProp(form, ids.HOUR, applicable ? state.hour : '', applicable);
        writeProp(form, ids.LABEL, applicable ? state.label : '', applicable);
        // DELIVERY_SLOT_RESERVATION_ID с клиента не отправляем никогда — его пишет только сервер.
    }

    function scheduleSync() {
        if (syncTimer) {
            return;
        }
        syncTimer = setTimeout(function () {
            syncTimer = null;
            sync();
        }, 30);
    }

    /* ---------------- события ---------------- */

    function setState(data) {
        var hour = data ? data.hour : '';
        state.date = data && data.date ? String(data.date) : '';
        state.hour = hour === undefined || hour === null || hour === '' ? '' : String(hour);
        state.label = data && data.label ? String(data.label) : '';
    }

    /** Если событие виджета по какой-то причине не дошло — берём значения из его полей. */
    function adoptWidgetInputs() {
        var d = document.getElementById(INPUT_IDS.date), h = document.getElementById(INPUT_IDS.hour),
            l = document.getElementById(INPUT_IDS.label);
        if (!hasSlot() && d && h && d.value && h.value !== '') {
            setState({date: d.value, hour: h.value, label: l ? l.value : ''});
        }
    }

    function onWidgetChange(e, data) {
        var detail = data || (e && e.originalEvent && e.originalEvent.detail) || (e && e.detail) || null;
        if (!detail) {
            state.date = state.hour = state.label = '';
            adoptWidgetInputs();
        } else {
            setState(detail);
        }
        debug('change', state);
        hideError();
        sync();
    }

    function bindJQuery() {
        if (jqBound || !window.jQuery) {
            return;
        }
        jqBound = true;
        // Делегирование на document: ловим событие, где бы виджет его ни вызвал.
        window.jQuery(document).on('bravoslots:change', onWidgetChange);
    }

    function onBeforeSendRequest(event) {
        var args = event && typeof event.getData === 'function' ? event.getData() : event,
            form = getForm();
        if (!form || !cfg) {
            return;
        }
        adoptWidgetInputs();
        sync(); // поля ORDER_PROP_* должны быть актуальны ДО BX.ajax.prepareForm()
        if (!args || args.action !== 'saveOrderAjax') {
            return;
        }
        if (cfg.required && isApplicable(form) && !hasSlot()) {
            args.cancel = true; // sendRequest() проверяет eventArgs.cancel и не отправляет заказ
            showError((cfg.messages && cfg.messages.required) || 'Выберите время доставки');
        }
    }

    function isSlotTakenAnswer(result) {
        var errors, key, list, i;
        if (result && result.bravoSlots && result.bravoSlots.error) {
            return result.bravoSlots.error === 'slot_unavailable';
        }
        // запасной вариант: ищем текст ошибки в result.order.ERROR (если ShowAjaxAnswer-обработчик не сработал)
        errors = result && result.order && result.order.ERROR;
        if (!errors || !cfg.messages || !cfg.messages.taken) {
            return false;
        }
        for (key in errors) {
            if (errors.hasOwnProperty(key)) {
                list = [].concat(errors[key]);
                for (i = 0; i < list.length; i++) {
                    if (String(list[i]).indexOf(cfg.messages.taken) !== -1) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    function onAjaxSuccess(result) {
        if (isSlotTakenAnswer(result)) {
            state.date = state.hour = state.label = '';
            ['date', 'hour', 'label'].forEach(function (k) {
                var el = document.getElementById(INPUT_IDS[k]);
                if (el) {
                    el.value = '';
                }
            });
            remountWidget(); // виджет заново запросит GET /api/v1/slots
            showError(cfg.messages.taken);
        }
        scheduleSync();
    }

    function observe(form) {
        var target = form.parentNode || form;
        if (observer || !window.MutationObserver) {
            return;
        }
        observer = new window.MutationObserver(function (mutations) {
            var root = document.getElementById(ROOT_ID), i;
            for (i = 0; i < mutations.length; i++) {
                if (!root || !root.contains(mutations[i].target)) {
                    scheduleSync(); // изменения внутри нашего контейнера (рендер виджета) не интересны
                    return;
                }
            }
        });
        observer.observe(target, {childList: true, subtree: true});
    }

    function init() {
        var form;
        cfg = window.BRAVO_SLOTS_CONFIG || null;
        if (!cfg) {
            return;
        }
        form = getForm();
        if (!form) {
            debug('checkout form not found');
            return;
        }
        if (window.BX) {
            if (typeof window.BX.addCustomEvent === 'function') {
                // Короткая форма без объекта — глобальный обработчик: ловит onAjaxSuccess любого BX.ajax.
                window.BX.addCustomEvent('onAjaxSuccess', onAjaxSuccess);
            }
            if (window.BX.Event && window.BX.Event.EventEmitter) {
                window.BX.Event.EventEmitter.subscribe(BEFORE_SEND_EVENT, onBeforeSendRequest);
            }
        }
        bindJQuery();
        sync();
        observe(form);
    }

    window.BravoSlotsCheckout = {
        sync: sync,
        remount: remountWidget,
        getState: function () {
            return {date: state.date, hour: state.hour, label: state.label};
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})(window, document);
