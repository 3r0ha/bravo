/* Раздел менеджера: расписание доставки на любые дни, заказы, режим показа. jQuery 3, как на brav-o.ru. */
(function ($) {
  'use strict';

  var $app = $('#mgr-app');
  var csrf = $app.data('csrf');
  var isDemo = String($app.data('demo')) === '1';
  var defaultLabel = String($app.data('default-label'));
  var state = null;      // окно покупателя: сегодня, завтра, послезавтра + заказы + настройки
  var sched = null;      // неделя расписания, которую сейчас смотрит менеджер
  var weekFrom = null;   // первый день ленты (YYYY-MM-DD)
  var selected = null;   // выбранный день (YYYY-MM-DD)
  var busy = false;
  var knownOrders = null;

  var WEEKDAY_FULL = { 'пн': 'понедельник', 'вт': 'вторник', 'ср': 'среда', 'чт': 'четверг', 'пт': 'пятница', 'сб': 'суббота', 'вс': 'воскресенье' };
  var WEEKDAY_ACC = { 'пн': 'в понедельник', 'вт': 'во вторник', 'ср': 'в среду', 'чт': 'в четверг', 'пт': 'в пятницу', 'сб': 'в субботу', 'вс': 'в воскресенье' };
  var MONTH_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  var moneyFmt = new Intl.NumberFormat('ru-RU');
  function money(kop) { return moneyFmt.format(Math.round(kop / 100)) + ' ₽'; }
  function plural(n, one, few, many) {
    var m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function icon(name, cls) {
    return '<svg class="i' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="/shared/icons.svg#' + name + '"></use></svg>';
  }
  /** «Набор шаров "Ура, девочка" 7 в 1» → «Ура, девочка» */
  function shortName(name) {
    var m = /"(.+)"/.exec(name);
    return m ? '«' + m[1] + '»' : name;
  }
  function hm(minutes) { return Math.floor(minutes / 60) + ':' + ('0' + (minutes % 60)).slice(-2); }
  function addDays(date, n) {
    var d = new Date(date + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function isoWeekday(date) {
    var d = new Date(date + 'T00:00:00Z').getUTCDay();
    return d === 0 ? 7 : d;
  }
  function nextWeekday(from, iso) { return addDays(from, (iso - isoWeekday(from) + 7) % 7); }
  function dateRu(date, withYear) {
    var opts = { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' };
    if (withYear) opts.year = 'numeric';
    return new Intl.DateTimeFormat('ru-RU', opts).format(new Date(date + 'T00:00:00Z')).replace(' г.', '');
  }

  toastr.options = { positionClass: 'toast-bottom-right', timeOut: 2500, newestOnTop: true, preventDuplicates: true };
  // Не больше двух уведомлений одновременно — чтобы не закрывали экран
  $.each(['success', 'info', 'error', 'warning'], function (_, type) {
    var original = toastr[type];
    toastr[type] = function () {
      var $items = $('#toast-container').children();
      if ($items.length >= 2) $items.last().remove();
      return original.apply(toastr, arguments);
    };
  });

  function request(method, url, body) {
    return $.ajax({
      method: method,
      url: url,
      data: body ? JSON.stringify(body) : undefined,
      contentType: body ? 'application/json' : undefined,
      dataType: 'json',
      headers: { 'X-CSRF-Token': csrf },
      cache: false
    }).fail(function (xhr) {
      if (xhr.status === 401) { window.location.href = '/manager/login'; return; }
      var msg = (xhr.responseJSON && xhr.responseJSON.message) || 'Не получилось сохранить — попробуйте ещё раз';
      toastr.error(msg);
    });
  }

  function load() {
    return request('GET', '/manager/api/plan').done(render);
  }
  function loadSchedule() {
    var from = weekFrom || '';
    return request('GET', '/manager/api/schedule?days=7' + (from ? '&from=' + from : '')).done(function (data) {
      sched = data;
      if (!weekFrom) weekFrom = data.from;
      if (!selected || !dayIn(sched, selected)) selected = sched.days[0].date;
      renderSchedule();
    });
  }
  function reloadAll() { return $.when(load(), loadSchedule()); }

  // ---------- данные ----------

  /** «Сегодня» / «Завтра» / «Вторник, 12 января 2027» */
  function dayTitle(date) {
    var quick = dayIn(state, date);
    return quick ? quick.label : cap(dateRu(date, date.slice(0, 4) !== state.localDate.slice(0, 4)));
  }

  function dayIn(src, date) {
    if (!src) return null;
    for (var i = 0; i < src.days.length; i++) if (src.days[i].date === date) return src.days[i];
    return null;
  }
  function ordersIn(list, date, hour) {
    return $.grep(list || [], function (o) { return o.deliveryDate === date && (hour === undefined || o.deliveryHour === hour); });
  }
  function nowMinutes() {
    var p = state.localTime.split(':');
    return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
  }

  function statusOf(slot) {
    var c = slot.capacity;
    if (slot.status === 'cutoff') return { cls: 'is-past', pill: 'pill--grey', text: 'Приём закончен', sub: slot.booked ? slot.booked + ' ' + plural(slot.booked, 'заказ', 'заказа', 'заказов') : '' };
    if (!slot.isOpen) return { cls: 'is-closed', pill: 'pill--grey', text: 'Закрыто', sub: slot.booked ? 'заказов: ' + slot.booked + ', они в силе' : 'покупатели не видят' };
    if (slot.booked >= c) return { cls: 'is-full', pill: 'pill--purple', text: 'Мест нет', sub: 'заказов: ' + slot.booked + ' из ' + c };
    return { cls: 'is-open', pill: 'pill--green', text: 'Открыто', sub: slot.booked ? 'заказов: ' + slot.booked + ' из ' + c : 'заказов пока нет' };
  }

  /** «4 часа» / «выходной» / «закрыто» — подпись дня в ленте */
  function daySummary(day) {
    var open = $.grep(day.slots, function (s) { return s.isOpen; }).length;
    if (day.isWeekend && !open) return 'выходной';
    if (!open) return 'закрыто';
    return open + ' ' + plural(open, 'час', 'часа', 'часов');
  }

  // ---------- окно покупателя, сводка, заказы ----------

  function render(data) {
    state = data;
    renderTop();
    renderCapacity();
    renderDays();
    renderOrders();
    if (isDemo) { renderScenarios(); updateDemoBar(); }
    if (sched) renderSchedule();
  }

  function renderTop() {
    var today = state.days[0];
    $('#today-date').text(cap(WEEKDAY_FULL[today.weekday] || today.weekday) + ', ' + today.dateLabel + ' · сейчас ' + hm(nowMinutes()));

    var free = $.grep(today.slots, function (s) { return s.status === 'available'; }).length;
    var todayOrders = ordersIn(state.orders, today.date).length;
    var all = state.orders || [];
    var sum = 0;
    $.each(all, function (_, o) { sum += o.totalKop; });

    var tiles = [
      today.isDeliveryDay
        ? { label: 'Свободных часов сегодня', value: String(free), accent: free > 0 }
        : { label: 'Сегодня', value: 'выходной', accent: false },
      { label: 'Заказов на сегодня', value: String(todayOrders) },
      { label: 'Предстоящих заказов', value: String(all.length) },
      { label: 'Сумма заказов', value: money(sum) }
    ];
    var $stats = $('#stats').empty();
    $.each(tiles, function (_, t) {
      $stats.append(
        $('<div class="mgr-stat"></div>').toggleClass('is-accent', !!t.accent)
          .append($('<span class="mgr-stat__label"></span>').text(t.label))
          .append($('<b class="mgr-stat__value"></b>').text(t.value))
      );
    });
  }

  function renderCapacity() {
    var c = state.capacity;
    $('#capacity-value').text(c + ' ' + plural(c, 'заказ', 'заказа', 'заказов'));
    $('[data-capacity="-1"]').prop('disabled', c <= 1);
    $('[data-capacity="1"]').prop('disabled', c >= 20);
  }

  function renderDays() {
    var $days = $('#days').empty();
    $.each(state.days, function (_, day) {
      var $day = $('<button type="button" class="mgr-day"></button>').attr('data-date', day.date).attr('title', 'Открыть расписание этого дня');
      $day.append(
        $('<div class="mgr-day__head"></div>')
          .append($('<b></b>').text(day.label))
          .append($('<span></span>').text(day.weekday + ', ' + day.dateLabel))
      );
      var $chips = $('<div class="mgr-day__chips"></div>');
      if (!day.isDeliveryDay) {
        $chips.append($('<span class="mgr-chip is-off"></span>').text('Выходной — доставки нет'));
      } else {
        var free = $.grep(day.slots, function (s) { return s.status === 'available'; });
        $.each(free, function (_, s) { $chips.append($('<span class="mgr-chip"></span>').text(s.label)); });
        if (!free.length) $chips.append($('<span class="mgr-chip is-off"></span>').text('Свободного времени нет'));
      }
      $day.append($chips);
      $days.append($day);
    });
  }

  function renderOrders() {
    var $wrap = $('#orders').empty();
    var orders = state.orders || [];
    var seen = {};
    $.each(orders, function (_, o) { seen[o.id] = true; });

    // Новые заказы, пока страница открыта
    if (knownOrders) {
      $.each(orders, function (_, o) {
        if (!knownOrders[o.id]) {
          toastr.success(dayTitle(o.deliveryDate).toLowerCase() + ', ' + o.deliveryLabel + ' · ' + o.customerName, 'Новый заказ № ' + o.id);
        }
      });
    }
    var fresh = knownOrders;
    knownOrders = seen;

    if (!orders.length) {
      $wrap.append($('<div class="mgr-empty"></div>').html(icon('cart')).append($('<span></span>').text('Заказов пока нет. Оформите заказ на сайте — он сразу появится здесь.')));
      return;
    }

    var dates = [];
    $.each(orders, function (_, o) { if ($.inArray(o.deliveryDate, dates) === -1) dates.push(o.deliveryDate); });
    $.each(dates, function (_, date) {
      var list = ordersIn(orders, date);
      var quick = dayIn(state, date);
      var $group = $('<div class="order-group"></div>');
      $group.append(
        $('<div class="order-group__head"></div>')
          .append($('<b></b>').text(quick ? quick.label : cap(dateRu(date, date.slice(0, 4) !== state.localDate.slice(0, 4)))))
          .append(quick ? $('<span></span>').text((WEEKDAY_FULL[quick.weekday] || '') + ', ' + quick.dateLabel) : null)
          .append($('<span class="pill pill--purple"></span>').text(list.length + ' ' + plural(list.length, 'заказ', 'заказа', 'заказов')))
      );
      $.each(list, function (_, o) {
        var sets = $.grep(o.items, function (i) { return i.kind === 'set'; });
        var $card = $('<article class="order"></article>').attr('id', 'order-' + o.id).toggleClass('is-new', !!(fresh && !fresh[o.id]));
        $card.append($('<div class="order__time"></div>').text(o.deliveryLabel));
        var $main = $('<div class="order__main"></div>');
        $main.append($('<div class="order__head"></div>')
          .append($('<b></b>').text('№ ' + o.id))
          .append($('<span></span>').text(o.customerName)));
        $main.append($('<a class="order__line"></a>').attr('href', 'tel:' + o.phone.replace(/[^\d+]/g, '')).html(icon('phone', 'i--sm')).append($('<span></span>').text(o.phone)));
        $main.append($('<div class="order__line"></div>').html(icon('pin', 'i--sm')).append($('<span></span>').text(o.address)));
        if (o.comment) $main.append($('<div class="order__line order__comment"></div>').html(icon('message', 'i--sm')).append($('<span></span>').text(o.comment)));
        $main.append($('<div class="order__items"></div>').text($.map(sets, function (i) { return shortName(i.name) + ' × ' + i.qty; }).join(' · ')));
        $card.append($main);
        $card.append($('<div class="order__total"></div>').text(money(o.totalKop)));
        $group.append($card);
      });
      $wrap.append($group);
    });
  }

  // ---------- расписание на любые дни ----------

  function renderSchedule() {
    if (!sched) return;
    var today = sched.today;
    $('[data-week="-1"]').prop('disabled', weekFrom <= today);
    $('#date-jump').attr('min', today);

    // Лента дней
    var $week = $('#week-days').empty();
    $.each(sched.days, function (_, d) {
      var isSel = d.date === selected;
      var parts = d.date.split('-');
      var $b = $('<button type="button" class="wday" role="tab"></button>')
        .attr('data-date', d.date)
        .attr('aria-selected', isSel ? 'true' : 'false')
        .toggleClass('is-selected', isSel)
        .toggleClass('is-today', d.offset === 0)
        .toggleClass('is-weekend', d.isWeekend)
        .toggleClass('is-closed', !$.grep(d.slots, function (s) { return s.isOpen; }).length);
      $b.append($('<span class="wday__dow"></span>').text(d.offset === 0 ? 'сегодня' : d.weekday));
      $b.append($('<span class="wday__num"></span>').text(parseInt(parts[2], 10)));
      $b.append($('<span class="wday__mon"></span>').text(MONTH_SHORT[parseInt(parts[1], 10) - 1]));
      $b.append($('<span class="wday__sum"></span>').text(daySummary(d)));
      if (d.hasOverrides) $b.append($('<span class="wday__dot" title="Расписание изменено"></span>'));
      $week.append($b);
    });

    var day = dayIn(sched, selected);
    if (!day) return;
    var withYear = selected.slice(0, 4) !== today.slice(0, 4);
    $('#day-title').text(cap(dateRu(selected, withYear)));
    var sub = (day.label ? day.label + ' · ' : '') + (day.hasOverrides ? 'расписание изменено вручную' : 'обычное расписание');
    $('#day-sub').text(sub).toggleClass('is-changed', day.hasOverrides);

    var editable = day.managerEditable;
    var anyFuture = $.grep(day.slots, function (s) { return s.status !== 'cutoff'; }).length > 0;
    $('[data-bulk]').prop('disabled', !editable || !anyFuture);
    $('[data-reset]').prop('disabled', !day.hasOverrides).toggle(day.hasOverrides);

    // Подсказка про день
    var $note = $('#day-note').empty();
    var notes = [];
    if (day.isWeekend && !day.isDeliveryDay) notes.push({ icon: 'info', text: 'Выходной — обычно доставки нет. Можно открыть часы в виде исключения.' });
    else if (day.isWeekend) notes.push({ icon: 'info', text: 'Выходной, но вы открыли часы — покупатели смогут выбрать это время.' });
    if (day.offset === 0 && state) notes.push({ icon: 'clock', text: 'Заказ на час принимаем не позже чем за ' + state.sameDayLeadMinutes + ' минут до начала.' });
    if (day.visibleToCustomersFrom) {
      var vf = day.visibleToCustomersFrom;
      var vfDay = vf === today ? 'сегодня' : (WEEKDAY_ACC[['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][new Date(vf + 'T00:00:00Z').getUTCDay()]] + ', ' + dateRu(vf).replace(/^[^,]+, /, ''));
      notes.push({ icon: 'store', text: 'Покупатели смогут выбрать этот день в календаре ' + vfDay + '. Настроить можно уже сейчас.' });
    } else if (day.offset >= 0 && day.offset <= 2) {
      notes.push({ icon: 'store', text: 'Покупатели уже видят этот день на сайте — изменения появятся у них сразу.' });
    } else if (day.offset > 2) {
      notes.push({ icon: 'store', text: 'Покупатели могут выбрать этот день в календаре на сайте — изменения появятся у них сразу.' });
    }
    $.each(notes, function (_, n) {
      $note.append($('<div class="day-note"></div>').html(icon(n.icon, 'i--sm')).append($('<span></span>').text(n.text)));
    });

    // Часы выбранного дня
    var $list = $('#day-slots').empty();
    var isToday = day.offset === 0 && state;
    var now = isToday ? nowMinutes() : null;
    var markerPlaced = !isToday;
    function marker() {
      markerPlaced = true;
      $list.append($('<div class="mgr-now" role="separator"></div>').append($('<span></span>').text('Сейчас ' + hm(now))));
    }
    $.each(day.slots, function (_, slot) {
      if (!markerPlaced && slot.hour * 60 > now) marker();
      var st = statusOf(slot);
      var canEdit = editable && slot.status !== 'cutoff';
      var $row = $('<div class="slot-row"></div>').addClass(st.cls).attr('data-hour', slot.hour);
      $row.append($('<div class="slot-row__time"></div>').text(slot.label));
      var $status = $('<div class="slot-row__status"></div>').append($('<span class="pill"></span>').addClass(st.pill).text(st.text));
      if (st.sub) $status.append($('<span class="slot-row__sub"></span>').text(st.sub));
      $row.append($status);
      var $orders = $('<div class="slot-row__orders"></div>');
      $.each(ordersIn(sched.orders, day.date, slot.hour), function (_, o) {
        $orders.append($('<a class="order-chip"></a>').attr('href', '#order-' + o.id).text('№' + o.id + ' · ' + o.customerName.split(' ')[0]));
      });
      $row.append($orders);
      $row.append(
        $('<button type="button" class="switch" role="switch"></button>')
          .attr('aria-checked', slot.isOpen ? 'true' : 'false')
          .attr('aria-label', (slot.isOpen ? 'Закрыть ' : 'Открыть ') + slot.label)
          .attr('title', canEdit ? (slot.isOpen ? 'Закрыть это время' : 'Открыть это время') : 'Время уже прошло')
          .attr('data-hour', slot.hour)
          .prop('disabled', !canEdit)
      );
      $list.append($row);
    });
    if (!markerPlaced) marker();
  }

  function selectDate(date) {
    if (!sched) return;
    var today = sched.today;
    if (date < today) date = today;
    selected = date;
    if (dayIn(sched, date)) { renderSchedule(); return; }
    weekFrom = date;
    loadSchedule();
  }

  // ---------- режим показа ----------

  function realDate() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: state.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }

  function scenarios() {
    var from = realDate();
    return [
      { key: null, title: 'Как сейчас на самом деле', text: cap(dateRu(from)) + ' — настоящие день и время.' },
      { key: 'weekday', at: nextWeekday(from, 1) + 'T08:00', title: 'Будний день, утро',
        text: cap(dateRu(nextWeekday(from, 1))) + ', 8:00. Можно открыть любые часы на сегодня.' },
      { key: 'friday', at: nextWeekday(from, 5) + 'T09:00', title: 'Пятница, утро',
        text: cap(dateRu(nextWeekday(from, 5))) + ', 9:00. Впереди выходные — покупатель видит только пятницу.' },
      { key: 'saturday', at: nextWeekday(from, 6) + 'T10:00', title: 'Суббота',
        text: cap(dateRu(nextWeekday(from, 6))) + ', 10:00. Выходной: покупатель может выбрать только понедельник.' }
    ];
  }

  function renderScenarios() {
    var active = state.demoClock && state.demoClock.shifted ? state.demoClock.scenario || 'custom' : null;
    var $list = $('#scenarios').empty();
    $.each(scenarios(), function (_, sc) {
      var checked = sc.key === active;
      $list.append(
        $('<button type="button" class="scenario" role="radio"></button>')
          .attr('aria-checked', checked ? 'true' : 'false')
          .toggleClass('is-active', checked)
          .attr('data-key', sc.key || '')
          .attr('data-at', sc.at || '')
          .append($('<span class="scenario__radio" aria-hidden="true"></span>'))
          .append($('<span class="scenario__text"></span>')
            .append($('<b></b>').text(sc.title))
            .append($('<span></span>').text(sc.text)))
      );
    });
    if (active === 'custom') {
      $list.append(
        $('<div class="scenario is-active is-static"></div>')
          .append($('<span class="scenario__radio" aria-hidden="true"></span>'))
          .append($('<span class="scenario__text"></span>')
            .append($('<b></b>').text('Свой день и час'))
            .append($('<span></span>').text(cap(state.demoClock.moment))))
      );
    }
  }

  function updateDemoBar() {
    var $text = $('.demo-bar__text > span');
    var $bar = $('.demo-bar');
    if (state.demoClock && state.demoClock.shifted) {
      $bar.addClass('demo-bar--scenario');
      $text.empty().append('<b>Режим показа:</b> <span class="long">представим, что </span>сейчас ').append($('<b></b>').text(state.demoClock.moment));
    } else {
      $bar.removeClass('demo-bar--scenario');
      $text.html('<b>Демонстрация</b> — заказы тестовые, оплата не подключена');
    }
  }

  function setScenario(at, key) {
    return request('PUT', '/manager/api/demo-clock', { localDateTime: at || null, scenario: key || undefined }).done(function (data) {
      knownOrders = null; // при смене дня не считаем старые заказы «новыми»
      weekFrom = null;
      selected = null;
      render(data);
      loadSchedule();
      toastr.info(at ? 'Сайт для покупателя тоже показывает этот день' : 'Вернулись к настоящему времени', at ? 'Режим показа включён' : 'Режим показа выключен');
    });
  }

  // ---------- действия ----------

  function selectedDay() { return dayIn(sched, selected); }

  $('#week-days').on('click', '.wday', function () { selectDate(String($(this).data('date'))); });
  $('#days').on('click', '.mgr-day', function () {
    selectDate(String($(this).data('date')));
    document.querySelector('.mgr-schedule').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('[data-week]').on('click', function () {
    if (!sched) return;
    var next = addDays(weekFrom, parseInt($(this).data('week'), 10) * 7);
    if (next < sched.today) next = sched.today;
    weekFrom = next;
    selected = next;
    loadSchedule();
  });
  $('#date-jump').on('change', function () {
    var v = $(this).val();
    if (v) selectDate(String(v));
  });

  $('#day-slots').on('click', '.switch', function () {
    if (busy || !sched) return;
    var $btn = $(this);
    var hour = parseInt($btn.data('hour'), 10);
    var open = $btn.attr('aria-checked') !== 'true';
    var day = selectedDay();
    var slot = $.grep(day.slots, function (s) { return s.hour === hour; })[0];
    busy = true;
    $btn.attr('aria-checked', open ? 'true' : 'false');
    request('PUT', '/manager/api/slots', { date: day.date, hours: [hour], isOpen: open })
      .done(function () {
        var when = day.label ? day.label : cap(dateRu(day.date).replace(/^[^,]+, /, ''));
        if (open) toastr.success(day.visibleToCustomersFrom ? 'Покупатели увидят это время, когда день станет ближе' : 'Покупатели уже могут выбрать это время', when + ', ' + slot.label + ' — открыто');
        else toastr.info(slot.booked ? 'Новых заказов на это время не будет. Уже оформленные заказы остаются в силе.' : 'Покупатели не увидят это время', when + ', ' + slot.label + ' — закрыто');
      })
      .always(function () { reloadAll().always(function () { busy = false; }); });
  });

  $('[data-bulk]').on('click', function () {
    if (busy || !sched) return;
    var open = $(this).data('bulk') === 'open';
    var day = selectedDay();
    var hours = $.map($.grep(day.slots, function (s) { return s.status !== 'cutoff'; }), function (s) { return s.hour; });
    if (!hours.length) { toastr.info('На этот день приём заказов уже закончился'); return; }
    busy = true;
    request('PUT', '/manager/api/slots', { date: day.date, hours: hours, isOpen: open })
      .done(function () { toastr.success(open ? 'Все часы этого дня открыты' : 'Весь день закрыт для новых заказов'); })
      .always(function () { reloadAll().always(function () { busy = false; }); });
  });

  $('[data-reset]').on('click', function () {
    if (busy || !sched) return;
    var day = selectedDay();
    busy = true;
    request('DELETE', '/manager/api/slots/' + day.date)
      .done(function () {
        toastr.success(day.isWeekend ? 'Выходной снова без доставки' : 'Снова как обычно: открыт только ' + defaultLabel);
      })
      .always(function () { reloadAll().always(function () { busy = false; }); });
  });

  $('[data-capacity]').on('click', function () {
    if (busy || !state) return;
    var next = state.capacity + parseInt($(this).data('capacity'), 10);
    if (next < 1 || next > 20) return;
    busy = true;
    request('PUT', '/manager/api/capacity', { capacity: next })
      .always(function () { reloadAll().always(function () { busy = false; }); });
  });

  $('#scenarios').on('click', 'button.scenario', function () {
    if (busy) return;
    var $s = $(this);
    if ($s.hasClass('is-active')) return;
    setScenario($s.attr('data-at'), $s.attr('data-key'));
  });

  $('#custom-time-form').on('submit', function (e) {
    e.preventDefault();
    var v = $('#custom-time-input').val();
    if (v) setScenario(v.slice(0, 16), 'custom');
  });

  reloadAll();
  // Покупатели оформляют заказы параллельно — обновляем картину каждые 10 секунд.
  setInterval(function () { if (!busy && !document.hidden) reloadAll(); }, 10000);
  $(window).on('focus', function () { if (!busy) reloadAll(); });
})(jQuery);
